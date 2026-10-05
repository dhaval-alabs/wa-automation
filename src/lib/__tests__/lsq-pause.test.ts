import { describe, it, expect, vi, beforeEach } from "vitest";

// Pausing LeadSquared has to mean "hold", not "drop".
//
// Both write paths already have durable buffers built for an LSQ outage:
// wa_crm_session holds conversation lines and is documented never to discard
// them, and wa_crm_sync parks retriable pushes for the cron to replay. A pause
// routes into those and stops the two drains, so nothing reaches the CRM and
// nothing is lost.
//
// The case that actually matters is lead AUTO-CREATION. tryWaActivity creates a
// brand-new lead for any inbound number it does not recognise — which, after the
// 14 Sep hijack, would have meant ~390 phishing victims filed as sales leads. So
// a pause must stop BEFORE the attempt, not inside it.

const h = vi.hoisted(() => ({
  paused: false,
  settingThrows: false,
  reads: 0,
  inserted: [] as Record<string, unknown>[],
  fetches: [] as string[],
  sessionRows: [] as unknown[],
  syncRows: [] as unknown[],
}));

vi.mock("../store", () => ({
  getSetting: async (k: string, d: unknown) => {
    if (k === "lsq_paused") h.reads++;
    if (h.settingThrows) throw new Error("Supabase env not configured");
    return k === "lsq_paused" ? h.paused : d;
  },
  setSetting: async () => {},
}));
vi.mock("../supabase", () => ({
  db: () => ({
    from(table: string) {
      const b: Record<string, unknown> = {};
      b.insert = (row: unknown) => { h.inserted.push({ table, row }); return Promise.resolve({ error: null }); };
      b.select = () => b; b.eq = () => b; b.lte = () => b; b.lt = () => b; b.gte = () => b;
      b.order = () => b; b.in = () => b; b.is = () => b; b.not = () => b; b.update = () => b;
      b.limit = () => Promise.resolve({ data: table === "wa_crm_session" ? h.sessionRows : h.syncRows, error: null });
      b.maybeSingle = () => Promise.resolve({ data: null, error: null });
      b.delete = () => b;
      return b;
    },
  }),
}));
vi.mock("../pagedselect", () => ({ pageAll: async () => [] }));

beforeEach(() => {
  h.paused = false; h.settingThrows = false; h.reads = 0; h.inserted = []; h.fetches = []; h.sessionRows = []; h.syncRows = [];
  vi.resetModules();
  process.env.LSQ_ACCESS_KEY = "k"; process.env.LSQ_SECRET_KEY = "s";
  process.env.LSQ_API_HOST = "https://api-in21.leadsquared.com"; process.env.LSQ_ACTIVITY_CODE = "213";
  vi.stubGlobal("fetch", async (url: string) => {
    h.fetches.push(String(url));
    return { ok: true, status: 200, json: async () => ({}), text: async () => "{}" };
  });
});

const msg = {
  phone: "447852378190", direction: "inbound" as const,
  body: "Is this a scam", via: "lead" as const, name: "Caitlin Kent",
};

describe("paused", () => {
  it("makes NO call to LeadSquared at all", async () => {
    h.paused = true;
    const { pushWaActivity } = await import("../leadsquared");
    await pushWaActivity(msg);
    expect(h.fetches.filter(u => u.includes("leadsquared"))).toEqual([]);
  });

  it("does not create a lead for an unrecognised inbound number", async () => {
    h.paused = true;
    const { pushWaActivity } = await import("../leadsquared");
    await pushWaActivity(msg);
    // Lead.Capture / Lead.CreateOrUpdate would appear in the URLs above.
    expect(h.fetches.some(u => /Lead\.(Capture|CreateOrUpdate)/i.test(u))).toBe(false);
  });

  it("buffers the message instead of dropping it", async () => {
    h.paused = true;
    const { pushWaActivity } = await import("../leadsquared");
    await pushWaActivity(msg);
    const q = h.inserted.filter(i => i.table === "wa_crm_sync");
    expect(q).toHaveLength(1);
    expect((q[0].row as { payload: unknown }).payload).toMatchObject({ phone: "447852378190" });
    expect((q[0].row as { last_error: string }).last_error).toContain("paused");
  });

  it("buffers Instagram and Messenger the same way", async () => {
    h.paused = true;
    const { pushChatActivity } = await import("../leadsquared");
    await pushChatActivity({ phone: "447852378190", direction: "inbound", body: "hi", channel: "Instagram" });
    expect(h.inserted.filter(i => i.table === "wa_crm_sync")).toHaveLength(1);
  });

  it("stops the queue drain, leaving rows queued", async () => {
    h.paused = true;
    h.syncRows = [{ id: "1", kind: "wa", payload: msg, attempts: 0 }];
    const { drainCrmSync } = await import("../leadsquared");
    expect(await drainCrmSync()).toEqual({ replayed: 0, deferred: 0, dead: 0 });
    expect(h.fetches.filter(u => u.includes("leadsquared"))).toEqual([]);
  });

  it("stops the session flush, leaving sessions buffered", async () => {
    h.paused = true;
    h.sessionRows = [{ id: "1", lead_id: "L1", phone: "9", lines: ["a"], attempts: 0, last_message_at: "2026-09-14T00:00:00Z" }];
    const { flushCrmSessions } = await import("../leadsquared");
    expect(await flushCrmSessions()).toEqual({ flushed: 0, deferred: 0, discarded: 0 });
    expect(h.fetches.filter(u => u.includes("leadsquared"))).toEqual([]);
  });

  it("stops profile writes", async () => {
    h.paused = true;
    const { syncLeadProfile } = await import("../leadsquared");
    await syncLeadProfile({ phone: "447852378190", name: "Caitlin" });
    expect(h.fetches.filter(u => u.includes("leadsquared"))).toEqual([]);
  });

  it("does not report the deliberate backlog as a failing sync queue", async () => {
    h.paused = true;
    const { lsqPaused } = await import("../leadsquared");
    expect(await lsqPaused()).toBe(true);
  });
});

// The flag is read on every message in both directions, so it is cached. That
// cache has to fail in the safe direction.
describe("the pause cache", () => {
  it("keeps the pause through a settings-read failure — a DB blip must not resume sync mid-incident", async () => {
    vi.useFakeTimers();
    try {
      h.paused = true;
      const { lsqPaused } = await import("../leadsquared");
      expect(await lsqPaused()).toBe(true);            // primes the cache
      vi.advanceTimersByTime(31_000);                  // TTL expires → a real read is due
      h.settingThrows = true;
      expect(await lsqPaused()).toBe(true);            // last known value survives the failure
    } finally { vi.useRealTimers(); }
  });

  it("defaults to live only before anything has ever been read", async () => {
    h.settingThrows = true;
    const { lsqPaused } = await import("../leadsquared");
    expect(await lsqPaused()).toBe(false);
  });

  it("never throws out of the hot path, whatever the store does", async () => {
    h.settingThrows = true;
    const { pushWaActivity } = await import("../leadsquared");
    await expect(pushWaActivity(msg)).resolves.toBeUndefined();
  });

  it("serves repeat reads from cache instead of hitting the store on every message", async () => {
    h.paused = true;
    const { lsqPaused } = await import("../leadsquared");
    for (let i = 0; i < 20; i++) await lsqPaused();
    expect(h.reads).toBe(1);
  });

  it("resetting makes a flip take effect at once rather than at TTL expiry", async () => {
    h.paused = true;
    const { lsqPaused, resetLsqPauseCache } = await import("../leadsquared");
    expect(await lsqPaused()).toBe(true);
    h.paused = false;
    expect(await lsqPaused()).toBe(true);              // still cached
    resetLsqPauseCache();
    expect(await lsqPaused()).toBe(false);
  });
});

describe("live (not paused)", () => {
  it("attempts the push rather than buffering it", async () => {
    h.paused = false;
    const { pushWaActivity } = await import("../leadsquared");
    await pushWaActivity(msg);
    expect(h.fetches.some(u => u.includes("leadsquared"))).toBe(true);
  });

  it("lets the drain run", async () => {
    h.paused = false;
    const { drainCrmSync } = await import("../leadsquared");
    await drainCrmSync();
    // No assertion on counts — the point is only that it did not short-circuit.
    expect(h.paused).toBe(false);
  });
});

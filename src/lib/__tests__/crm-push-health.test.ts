import { describe, it, expect, vi, beforeEach } from "vitest";

// The Live Chat status bar answers one question: is chat data actually reaching
// LeadSquared right now?
//
// It has to be the WRITE path, not the read path. In July 2026 LeadSquared kept
// answering lead lookups while rejecting every activity Create — the custom
// activity type had been deactivated, so the event code no longer resolved. The
// settings page said "Connected" for a full day while nothing reached a single
// timeline. lsqHealthCheck() only proves we can READ, so these counters are what
// the bar reads instead.

const h = vi.hoisted(() => ({
  configured: true,
  syncPending: 0,
  syncDead: 0,
  heldSessions: 0,
  flushHealth: null as Record<string, unknown> | null,
}));

vi.mock("../supabase", () => ({
  db: () => ({
    from(table: string) {
      const b: Record<string, unknown> = {
        select: (_c?: string, opts?: { head?: boolean }) => {
          if (opts?.head) {
            b.eq = (_k: string, v: string) => Promise.resolve({
              count: table === "wa_crm_sync" ? (v === "pending" ? h.syncPending : h.syncDead) : 0,
              error: null,
            });
            b.gt = () => Promise.resolve({ count: h.heldSessions, error: null });
          }
          return b;
        },
        eq: () => b,
        gt: () => b,
        maybeSingle: () => Promise.resolve({ data: h.flushHealth ? { value: h.flushHealth } : null, error: null }),
        upsert: () => Promise.resolve({ error: null }),
      };
      return b;
    },
  }),
}));

vi.mock("../errors", () => ({ errorMessage: (e: unknown) => String(e) }));

const ENV = { ...process.env };
beforeEach(() => {
  vi.resetModules();
  process.env = { ...ENV };
  if (h.configured) {
    process.env.LSQ_ACCESS_KEY = "a"; process.env.LSQ_SECRET_KEY = "b";
    process.env.LSQ_API_HOST = "https://api.example.com"; process.env.LSQ_ACTIVITY_CODE = "210";
  }
  h.syncPending = 0; h.syncDead = 0; h.heldSessions = 0; h.flushHealth = null;
});

const health = async () => (await import("../leadsquared")).crmPushHealth();

describe("everything is landing", () => {
  it("reports ok when nothing is queued and nothing has failed", async () => {
    const r = await health();
    expect(r.state).toBe("ok");
    expect(r.detail).toMatch(/pushed to LeadSquared/i);
  });

  it("surfaces when the last successful push happened", async () => {
    h.flushHealth = { at: "2026-08-27T10:00:00Z", flushed: 3, deferred: 0, lastError: "", lastOkAt: "2026-08-27T10:00:00Z" };
    expect((await health()).lastOkAt).toBe("2026-08-27T10:00:00Z");
  });
});

describe("a backlog is not a failure", () => {
  it("reports syncing, not failing, when work is merely queued", async () => {
    h.syncPending = 12;
    const r = await health();
    expect(r.state).toBe("syncing");
    expect(r.detail).toMatch(/retrying automatically/i);
  });

  it("counts held conversations alongside the queue", async () => {
    h.syncPending = 2; h.heldSessions = 3;
    expect((await health()).detail).toMatch(/5 updates waiting/);
  });

  it("says 'update' not 'updates' for exactly one", async () => {
    h.syncPending = 1;
    expect((await health()).detail).toMatch(/1 update waiting/);
  });
});

describe("the July outage shape — buffered WITH an error behind it", () => {
  it("reports failing and quotes what LeadSquared said", async () => {
    h.heldSessions = 4;
    h.flushHealth = { at: "2026-08-27T10:00:00Z", flushed: 0, deferred: 4, lastError: "Invalid event code", lastOkAt: null };
    const r = await health();
    expect(r.state).toBe("failing");
    expect(r.detail).toContain("Invalid event code");
  });

  it("a failure outranks a backlog — the error is the actionable part", async () => {
    h.syncPending = 500;                       // lots queued …
    h.heldSessions = 2;
    h.flushHealth = { lastError: "MXInvalidActivityException", lastOkAt: null };
    expect((await health()).state).toBe("failing");   // … but this is what matters
  });

  it("held WITHOUT an error is just a backlog, not a failure", async () => {
    h.heldSessions = 3;
    h.flushHealth = { lastError: "", lastOkAt: "2026-08-27T10:00:00Z" };
    expect((await health()).state).toBe("syncing");
  });
});

describe("dead pushes need a person", () => {
  it("reports failing even when nothing is currently held", async () => {
    h.syncDead = 7;
    const r = await health();
    expect(r.state).toBe("failing");
    expect(r.dead).toBe(7);
  });

  it("explains itself when there is no LeadSquared error text to quote", async () => {
    h.syncDead = 1;
    expect((await health()).detail).toMatch(/gave up after repeated failures/i);
  });
});

describe("not configured", () => {
  it("reports off, so the bar can stay out of the way entirely", async () => {
    delete process.env.LSQ_ACCESS_KEY;
    const r = await health();
    expect(r.state).toBe("off");
    expect(r.configured).toBe(false);
  });

  it("makes no database calls at all in that case", async () => {
    delete process.env.LSQ_ACCESS_KEY;
    h.syncDead = 99;                       // would force "failing" if it were read
    expect((await health()).state).toBe("off");
  });
});

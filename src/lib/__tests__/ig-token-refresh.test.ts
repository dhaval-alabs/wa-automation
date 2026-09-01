// An Instagram token lasts 60 days and dies invisibly.
//
// The channel row still reads active, outbound starts failing with an OAuth error
// in a log nobody reads, and inbound simply stops. That was survivable while an
// admin pasted the token by hand — they could paste a new one. Now that accounts
// are connected by clicking a button, nobody will find out until someone notices
// the DMs went quiet weeks ago. So the sweep is the feature, not a nicety.
import { describe, it, expect, vi, beforeEach } from "vitest";

const h = vi.hoisted(() => ({
  channels: [] as Record<string, unknown>[],
  settings: new Map<string, unknown>(),
  tokenWrites: [] as { id: string; token: string }[],
  refresh: null as null | ((t: string) => { ok: boolean; token?: string; error?: string }),
  listThrows: false,
  writeThrows: false,
}));

vi.mock("../channels", () => ({
  listChannels: async () => { if (h.listThrows) throw new Error("db down"); return h.channels; },
  updateChannelToken: async (id: string, token: string) => {
    if (h.writeThrows) throw new Error("write failed");
    h.tokenWrites.push({ id, token });
  },
}));
vi.mock("../store", () => ({
  getSetting: async (k: string, fb: unknown) => (h.settings.has(k) ? h.settings.get(k) : fb),
  setSetting: async (k: string, v: unknown) => { h.settings.set(k, v); },
}));
vi.mock("../iglogin", () => ({
  refreshIgToken: async (t: string) => h.refresh!(t),
  igTokenRefreshedKey: (id: string) => `ig_token_refreshed_at:${id}`,
}));

const ig = (over: Record<string, unknown> = {}) =>
  ({ id: "ch-ig", kind: "instagram", name: "@brand", token: "long-1", active: true, ...over });

const NOW = Date.parse("2026-09-02T09:00:00Z");
const run = async (now = NOW) => (await import("../igtokens")).drainIgTokenRefresh(now);

beforeEach(() => {
  vi.resetModules();
  h.channels = [ig()];
  h.settings.clear();
  h.tokenWrites.length = 0;
  h.listThrows = false;
  h.writeThrows = false;
  h.refresh = () => ({ ok: true, token: "long-2" });
});

describe("what it refreshes", () => {
  it("extends a token that has never been refreshed", async () => {
    const r = await run();
    expect(r).toEqual({ checked: 1, refreshed: 1, failed: 0 });
    expect(h.tokenWrites).toEqual([{ id: "ch-ig", token: "long-2" }]);
  });

  it("touches only Instagram channels", async () => {
    // A WhatsApp or web-chat token is not an Instagram token and this endpoint
    // would reject it — a sweep that tried would look permanently broken.
    h.channels = [ig(), { id: "ch-wa", kind: "whatsapp", name: "+91", token: "wa", active: true },
                  { id: "ch-web", kind: "webchat", name: "site", token: "", active: true }];
    await run();
    expect(h.tokenWrites.map(w => w.id)).toEqual(["ch-ig"]);
  });

  it("skips a channel switched off, and one with no token", async () => {
    h.channels = [ig({ id: "off", active: false }), ig({ id: "empty", token: "" })];
    expect(await run()).toEqual({ checked: 0, refreshed: 0, failed: 0 });
    expect(h.tokenWrites).toEqual([]);
  });
});

describe("pacing", () => {
  it("refreshes at most once a day, though the cron runs every minute", async () => {
    // The gate is what stops this hammering Meta 1,440 times a day — not the
    // schedule, which is shared with everything else in the queue drain.
    h.settings.set("ig_token_refreshed_at:ch-ig", new Date(NOW - 60 * 60_000).toISOString());
    expect(await run()).toEqual({ checked: 0, refreshed: 0, failed: 0 });
    expect(h.tokenWrites).toEqual([]);
  });

  it("comes back round the next day", async () => {
    h.settings.set("ig_token_refreshed_at:ch-ig", new Date(NOW - 25 * 60 * 60_000).toISOString());
    expect((await run()).refreshed).toBe(1);
  });

  it("treats an unreadable stamp as never refreshed rather than skipping forever", async () => {
    h.settings.set("ig_token_refreshed_at:ch-ig", "not-a-date");
    expect((await run()).refreshed).toBe(1);
  });
});

describe("failure handling", () => {
  it("records a refusal loudly but keeps going to the next channel", async () => {
    // Meta refuses a token younger than 24 hours by design, so this is expected
    // noise on a new channel and a real warning on an old one.
    h.channels = [ig({ id: "a" }), ig({ id: "b" })];
    h.refresh = (t: string) => t === "long-1" ? { ok: false, error: "token too new" } : { ok: true, token: "x" };
    const r = await run();
    expect(r.failed).toBe(2);          // both share the same starting token
    expect(h.tokenWrites).toEqual([]);
  });

  it("does NOT stamp a refresh it failed to store, so the next sweep retries", async () => {
    // Stamping first would mean one failed write costs 24 hours of the 60-day
    // budget, silently, every time.
    h.writeThrows = true;
    const r = await run();
    expect(r.failed).toBe(1);
    expect(h.settings.has("ig_token_refreshed_at:ch-ig")).toBe(false);
  });

  it("stamps only after the token is actually stored", async () => {
    await run();
    expect(h.settings.get("ig_token_refreshed_at:ch-ig")).toBe(new Date(NOW).toISOString());
  });

  it("never throws when the channel list can't be read — the cron must survive", async () => {
    h.listThrows = true;
    await expect(run()).resolves.toEqual({ checked: 0, refreshed: 0, failed: 0 });
  });
});

// The health page must not be the thing that rate-limits the account.
//
// Two behaviours, proved by counting Graph calls rather than by reading the
// code: a second page load inside the cache window costs nothing, and a WABA
// that already answered #80008 is not called again until its cool-off ends.
import { describe, it, expect, vi, beforeEach, beforeAll, afterAll } from "vitest";

const h = vi.hoisted(() => ({
  graphCalls: 0,
  settings: {} as Record<string, unknown>,
  rateLimited: false,
}));

vi.mock("../channels", () => ({
  listChannels: async () => ([
    { id: "c1", kind: "whatsapp", active: true, name: "PPC SM", phoneId: "p1", wabaId: "w1", token: "t1", appId: "a1", tenantId: "T" },
    { id: "c2", kind: "whatsapp", active: true, name: "Organic", phoneId: "p2", wabaId: "w2", token: "t2", appId: "a1", tenantId: "T" },
  ]),
  credsFor: async () => undefined,
}));
vi.mock("../store", () => ({
  getSetting: async (k: string, fb: unknown) => (k in h.settings ? h.settings[k] : fb),
  setSetting: async (k: string, v: unknown) => { h.settings[k] = v; },
}));
// The unscoped cache, the WABA throttle record and the hourly stamp are
// platform state (platformsettings.ts); same backing map as the store here.
vi.mock("../platformsettings", () => ({
  getPlatformSetting: async (k: string, fb: unknown) => (k in h.settings ? h.settings[k] : fb),
  setPlatformSetting: async (k: string, v: unknown) => { h.settings[k] = v; },
}));
// health.ts calls the GLOBAL fetch, not extFetch — mocking the wrong one
// made an earlier version of this test pass while counting nothing.
const realFetch = globalThis.fetch;
beforeAll(() => {
  globalThis.fetch = (async (url: unknown) => {
    if (!String(url).includes("graph.facebook.com")) return realFetch(url as string);
    h.graphCalls += 1;
    return {
      ok: !h.rateLimited,
      status: h.rateLimited ? 400 : 200,
      json: async () => (h.rateLimited
        ? { error: { message: "(#80008) There have been too many calls to this WhatsApp Business account." } }
        : { data: [] }),
      text: async () => "{}",
    } as unknown as Response;
  }) as typeof fetch;
});
afterAll(() => { globalThis.fetch = realFetch; });

const { runHealthChecks } = await import("../health");

beforeEach(() => { h.graphCalls = 0; h.settings = {}; h.rateLimited = false; });

describe("a second page load inside the window", () => {
  it("costs no Graph calls at all", async () => {
    await runHealthChecks("T");
    const first = h.graphCalls;
    expect(first, "the first run should actually call Meta").toBeGreaterThan(0);

    h.graphCalls = 0;
    await runHealthChecks("T");
    expect(h.graphCalls, "the second load called Meta again").toBe(0);
  });

  it("still returns the answers, not an empty page", async () => {
    await runHealthChecks("T");
    const second = await runHealthChecks("T");
    expect(second.length).toBeGreaterThan(0);
  });

  it("says the answers are cached rather than pretending they are live", async () => {
    await runHealthChecks("T");
    const second = await runHealthChecks("T");
    expect(JSON.stringify(second)).toMatch(/checked|cached|ago/i);
  });
});

describe("a WABA Meta is already throttling", () => {
  // The cache alone would hide the backoff: a forced run inside the floor
  // still serves the cache, so an earlier version of these tests passed
  // without the backoff existing. Expiring the cache and keeping the
  // throttle is the real case — ten minutes later, still rate-limited.
  const cacheExpires = () => { delete h.settings["health_cache:T"]; };

  it("is not called again on the next load", async () => {
    h.rateLimited = true;
    await runHealthChecks("T");          // discovers the throttle
    expect(h.graphCalls).toBeGreaterThan(0);

    cacheExpires();
    h.graphCalls = 0;
    await runHealthChecks("T");
    expect(h.graphCalls, "it called a rate-limited account again").toBe(0);
  });

  it("says so once, instead of repeating the same red row six times", async () => {
    h.rateLimited = true;
    await runHealthChecks("T");
    cacheExpires();
    const again = await runHealthChecks("T");
    const paused = again.filter(c => /checks paused/i.test(String(c.label)));
    expect(paused.length, "nothing told the reader why the checks stopped").toBeGreaterThan(0);
    // Two numbers share one throttled WABA each, so two rows — not the six
    // identical red ones per number that the page showed before.
    expect(paused.length, "one row per number, not one per check").toBeLessThanOrEqual(2);
    expect(String(paused[0].detail)).toMatch(/80008/);
  });

});

describe("the FIRST run that hits the limit", () => {
  // The backoff only spares the NEXT load. On the run that first meets #80008
  // every check came back red, and that wall of red was cached for ten
  // minutes — so the operator saw a WABA in meltdown over a transient
  // throttle. The storm has to be collapsed in the same run.
  it("shows no red #80008 FAILING rows — a throttle is not a broken number", async () => {
    h.rateLimited = true;
    const out = await runHealthChecks("T");
    const redRateLimited = out.filter(c => c.ok === false && /80008/.test(String(c.detail)));
    expect(redRateLimited, "a rate-limit storm is still rendered as failures").toEqual([]);
  });

  it("collapses to one amber paused row per number, right away", async () => {
    h.rateLimited = true;
    const out = await runHealthChecks("T");
    const paused = out.filter(c => /checks paused/i.test(String(c.label)));
    // c1 (w1) and c2 (w2): two numbers, two rows — not the dozen red ones.
    expect(paused.length).toBe(2);
    expect(paused.every(c => c.ok === true && c.warn === true)).toBe(true);
    expect(String(paused[0].detail)).toMatch(/80008/);
  });

  it("caches the collapsed answer, so the stare-at-red window is gone too", async () => {
    h.rateLimited = true;
    await runHealthChecks("T");
    // Second load is served from cache (no new Graph calls) and must be the
    // amber version, not the red one that used to be stored.
    h.graphCalls = 0;
    const again = await runHealthChecks("T");
    expect(h.graphCalls).toBe(0);
    expect(again.filter(c => c.ok === false && /80008/.test(String(c.detail)))).toEqual([]);
    expect(again.some(c => /checks paused/i.test(String(c.label)))).toBe(true);
  });
});

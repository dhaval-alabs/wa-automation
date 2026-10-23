// Platform health state must be stored ONCE, not once per workspace.
//
// On 23 Oct Meta blocked the app (application-level rate limit, 100%). Its own
// endpoint table: 2,651 GET /{phone-number-id} and 2,651 GET
// /{phone-number-id}/whatsapp_business_profile in 24 hours — the pair
// checkNumber + checkProfile make for every number on every health run.
//
// Two faults multiplied each other:
//
//   • drainHealthAlerts read its "last checked" stamp through the
//     workspace-scoped getSetting, and the cron opens one pass per workspace.
//     So the hourly, UNSCOPED, every-number check ran once per workspace per
//     hour, not once per hour.
//   • Each of those passes then wrote `health_cache:all` into its own
//     workspace. The owner console reads that key with no workspace open, so
//     the read saw two rows, maybeSingle() errored, and every owner screen
//     re-ran every number live.
//
// The store double below reproduces both: settings are scoped to the pass's
// workspace, and an unscoped read of a key two workspaces hold returns the
// fallback, exactly as getSetting does in production.
import { describe, it, expect, vi, beforeEach, beforeAll, afterAll } from "vitest";

const h = vi.hoisted(() => ({
  graphCalls: 0,
  tenant: null as string | null,                       // the cron pass's workspace; null = unscoped
  rows: [] as { tenant: string; key: string; value: unknown }[],
  platform: {} as Record<string, unknown>,
}));

vi.mock("../channels", () => ({
  listChannels: async () => ([
    { id: "c1", kind: "whatsapp", active: true, name: "PPC SM", phoneId: "p1", wabaId: "w1", token: "t1", appId: "a1", tenantId: "COMPANY" },
    { id: "c2", kind: "whatsapp", active: true, name: "Organic", phoneId: "p2", wabaId: "w1", token: "t2", appId: "a1", tenantId: "COMPANY" },
  ]),
  credsFor: async () => undefined,
}));
vi.mock("../store", () => ({
  getSetting: async (k: string, fb: unknown) => {
    const hits = h.rows.filter(r => r.key === k && (h.tenant === null || r.tenant === h.tenant));
    return hits.length === 1 ? hits[0].value : fb;   // >1 row unscoped = maybeSingle() error = fallback
  },
  setSetting: async (k: string, v: unknown) => {
    const t = h.tenant ?? "COMPANY";
    h.rows = h.rows.filter(r => !(r.key === k && r.tenant === t));
    h.rows.push({ tenant: t, key: k, value: v });
  },
}));
vi.mock("../platformsettings", () => ({
  getPlatformSetting: async (k: string, fb: unknown) => (k in h.platform ? h.platform[k] : fb),
  setPlatformSetting: async (k: string, v: unknown) => { h.platform[k] = v; },
}));
vi.mock("../whatsapp", async (orig) => ({
  ...(await orig<typeof import("../whatsapp")>()),
  sendText: async () => ({ id: "m1" }),
}));

const realFetch = globalThis.fetch;
beforeAll(() => {
  globalThis.fetch = (async (url: unknown) => {
    if (!String(url).includes("graph.facebook.com")) return realFetch(url as string);
    h.graphCalls += 1;
    return { ok: true, status: 200, json: async () => ({ data: [] }), text: async () => "{}" } as unknown as Response;
  }) as typeof fetch;
});
afterAll(() => { globalThis.fetch = realFetch; });

const { runHealthChecks, drainHealthAlerts } = await import("../health");

beforeEach(() => { h.graphCalls = 0; h.tenant = null; h.rows = []; h.platform = {}; });

describe("the hourly platform check", () => {
  it("runs once per hour in total, not once per workspace pass", async () => {
    h.tenant = "COMPANY";
    const first = await drainHealthAlerts();
    expect(first.checked).toBe(true);
    expect(h.graphCalls).toBeGreaterThan(0);

    h.graphCalls = 0;
    h.tenant = "TRIAL";                 // the next workspace's pass, same tick
    const second = await drainHealthAlerts();
    expect(second.checked).toBe(false);
    expect(h.graphCalls).toBe(0);
  });
});

describe("the owner console", () => {
  it("is served from the cache the hourly check wrote, whichever workspace's pass wrote it", async () => {
    h.tenant = "TRIAL";
    await drainHealthAlerts();

    h.graphCalls = 0;
    h.tenant = null;                    // owner route: no workspace open
    await runHealthChecks();
    expect(h.graphCalls).toBe(0);
  });

  it("caches its own run, so a second screen inside the window costs nothing", async () => {
    // Even with stale per-workspace rows lying around from before the fix.
    h.rows.push({ tenant: "COMPANY", key: "health_cache:all", value: { at: new Date(0).toISOString(), checks: [] } });
    h.rows.push({ tenant: "TRIAL", key: "health_cache:all", value: { at: new Date(0).toISOString(), checks: [] } });

    await runHealthChecks();
    expect(h.graphCalls).toBeGreaterThan(0);
    h.graphCalls = 0;
    await runHealthChecks();
    expect(h.graphCalls).toBe(0);
  });
});

// ── Meta's own usage figure ──────────────────────────────────────────────────
//
// The block on 23 Oct followed a week at 60–95% that nothing in the portal
// showed. The reading metausage.ts keeps is now a health check — so the hourly
// alert fires on it — and at the pause line the per-number checks stop, since
// they are exactly the background traffic that filled the meter.
describe("Meta app rate limit", () => {
  const usage = (pct: number) => { h.platform.meta_app_usage = { pct, at: new Date().toISOString() }; };

  it("is a health check that fails at the pause line", async () => {
    usage(91);
    const checks = await runHealthChecks();
    const row = checks.find(c => c.key === "meta_app_usage");
    expect(row?.ok).toBe(false);
    expect(row?.detail).toContain("91%");
  });

  it("warns, but passes, in between", async () => {
    usage(70);
    const row = (await runHealthChecks()).find(c => c.key === "meta_app_usage");
    expect(row).toMatchObject({ ok: true, warn: true });
  });

  it("pauses the per-number checks at the pause line, with one row per number saying so", async () => {
    usage(91);
    const checks = await runHealthChecks();
    expect(h.graphCalls).toBe(0);
    expect(checks.filter(c => /checks paused/.test(c.label))).toHaveLength(2);
  });

  it("runs the per-number checks normally below it", async () => {
    usage(40);
    await runHealthChecks();
    expect(h.graphCalls).toBeGreaterThan(0);
  });
});

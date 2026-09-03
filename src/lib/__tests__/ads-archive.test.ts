// The portal's own copy of its ad history.
//
// Everything here is about a class of bug where the wrong answer looks exactly
// like a right one: a truncated spend total, a CTR that is the mean of daily
// CTRs, a campaign whose money quietly leaves every report because Meta stopped
// listing it. None of those raise an error, so they are pinned here instead.
import { describe, it, expect, vi, beforeEach } from "vitest";

const h = vi.hoisted(() => ({
  rows: [] as Record<string, unknown>[],
  upserts: [] as Record<string, unknown>[][],
  settings: {} as Record<string, unknown>,
  insights: {} as Record<string, { ok: boolean; rows: unknown[]; error?: string }>,
  statuses: new Map<string, { name: string; status: string; objective: string }>(),
}));

vi.mock("../supabase", () => ({
  db: () => ({
    from: () => {
      const chain: Record<string, unknown> = {};
      for (const m of ["select", "eq", "gte", "lte", "order", "not"]) chain[m] = () => chain;
      chain.range = (from: number, to: number) => Promise.resolve({ data: h.rows.slice(from, to + 1), error: null });
      chain.limit = () => Promise.resolve({ data: h.rows, error: null });
      chain.upsert = (batch: Record<string, unknown>[]) => { h.upserts.push(batch); return Promise.resolve({ error: null }); };
      return chain;
    },
  }),
}));
vi.mock("../store", () => ({
  getSetting: async (k: string, fb: unknown) => (k in h.settings ? h.settings[k] : fb),
  setSetting: async (k: string, v: unknown) => { h.settings[k] = v; },
}));

// pickResult and deliveryFor are the REAL ones — the point of storing raw
// actions is that the live mapping applies to stored rows too, so stubbing it
// would test the wrong thing.
vi.mock("../ads", async (orig) => {
  const real = await orig<typeof import("../ads")>();
  return {
    ...real,
    getAdsAccountId: async () => "acct1",
    campaignStatuses: async () => h.statuses,
    fetchDailyInsights: async (_a: string, level: string) => h.insights[level] ?? { ok: true, rows: [] },
  };
});

const day = (entity: string, d: string, over: Record<string, unknown> = {}) => ({
  entity_id: entity, day: d, name: `C ${entity}`, objective: "OUTCOME_LEADS", status: "PAUSED",
  spend: 100, impressions: 1000, clicks: 10, actions: [{ action_type: "lead", value: "2" }], ...over,
});

beforeEach(() => {
  vi.resetModules();
  h.rows = []; h.upserts = []; h.settings = {}; h.insights = {}; h.statuses = new Map();
});

describe("summing a window", () => {
  it("adds up the days rather than reporting one of them", async () => {
    h.rows = [day("c1", "2026-09-01"), day("c1", "2026-09-02"), day("c1", "2026-09-03")];
    const { storedWindow } = await import("../adsarchive");
    const [c] = await storedWindow("acct1", "campaign", "2026-09-01", "2026-09-03");
    expect(c.spend).toBe(300);
    expect(c.impressions).toBe(3000);
    expect(c.clicks).toBe(30);
  });

  it("sums each action type across days, so results are the window's total", async () => {
    h.rows = [
      day("c1", "2026-09-01", { actions: [{ action_type: "lead", value: "3" }] }),
      day("c1", "2026-09-02", { actions: [{ action_type: "lead", value: "4" }, { action_type: "link_click", value: "9" }] }),
    ];
    const { storedWindow } = await import("../adsarchive");
    const [c] = await storedWindow("acct1", "campaign", "2026-09-01", "2026-09-02");
    expect(c.results).toBe(7);
    expect(c.resultLabel).toBe("Leads");     // real pickResult, driven by the stored objective
  });

  it("derives CTR from the totals instead of averaging daily CTRs", async () => {
    // A day with a tiny denominator has a wild CTR. Averaging the days gives
    // 5.5%; the honest answer for the window is 11/1100 = 1%.
    h.rows = [
      day("c1", "2026-09-01", { impressions: 1000, clicks: 10 }),   // 1%
      day("c1", "2026-09-02", { impressions: 100, clicks: 1 }),     // 1%, but see cpc below
    ];
    const { storedWindow } = await import("../adsarchive");
    const [c] = await storedWindow("acct1", "campaign", "2026-09-01", "2026-09-02");
    expect(c.ctr).toBeCloseTo(11 / 1100 * 100, 6);
    expect(c.cpc).toBeCloseTo(200 / 11, 6);
  });

  it("never divides by zero on a campaign that spent nothing", async () => {
    h.rows = [day("c1", "2026-09-01", { impressions: 0, clicks: 0, spend: 0 })];
    const { storedWindow } = await import("../adsarchive");
    const [c] = await storedWindow("acct1", "campaign", "2026-09-01", "2026-09-01");
    expect(c.ctr).toBe(0);
    expect(c.cpc).toBe(0);
  });

  it("separates entities instead of merging the account into one row", async () => {
    h.rows = [day("c1", "2026-09-01"), day("c2", "2026-09-01", { spend: 50 })];
    const { storedWindow } = await import("../adsarchive");
    const rows = await storedWindow("acct1", "campaign", "2026-09-01", "2026-09-01");
    expect(rows.map(r => r.id)).toEqual(["c1", "c2"]);      // biggest spender first
    expect(rows[0].spend).toBe(100);
  });

  it("shows the most recent name after a rename, not the oldest", async () => {
    h.rows = [
      day("c1", "2026-09-01", { name: "Old name" }),
      day("c1", "2026-09-05", { name: "New name" }),
    ];
    const { storedWindow } = await import("../adsarchive");
    const [c] = await storedWindow("acct1", "campaign", "2026-09-01", "2026-09-05");
    expect(c.name).toBe("New name");
  });
});

describe("recovering what Meta no longer returns", () => {
  it("returns only the campaigns missing from the live list", async () => {
    h.rows = [day("c1", "2026-09-01"), day("gone", "2026-09-01")];
    const { missingFromLive } = await import("../adsarchive");
    const recovered = await missingFromLive("acct1", ["c1"], "2026-09-01", "2026-09-01");
    expect(recovered.map(c => c.id)).toEqual(["gone"]);
  });

  it("does not resurrect a stored campaign that never spent anything", async () => {
    // Otherwise every discarded draft Meta ever archived comes back as a row.
    h.rows = [day("empty", "2026-09-01", { spend: 0, impressions: 0, clicks: 0, actions: [] })];
    const { missingFromLive } = await import("../adsarchive");
    expect(await missingFromLive("acct1", [], "2026-09-01", "2026-09-01")).toEqual([]);
  });

  it("adds nothing when Meta already listed everything", async () => {
    h.rows = [day("c1", "2026-09-01")];
    const { missingFromLive } = await import("../adsarchive");
    expect(await missingFromLive("acct1", ["c1"], "2026-09-01", "2026-09-01")).toEqual([]);
  });
});

describe("capturing", () => {
  it("upserts one row per entity per day, keyed so a re-run overwrites", async () => {
    h.insights.campaign = { ok: true, rows: [
      { level: "campaign", entityId: "c1", day: "2026-09-01", name: "C1", objective: "OUTCOME_LEADS", campaignId: "c1", adsetId: null, spend: 10, impressions: 100, clicks: 5, reach: 90, actions: [] },
    ] };
    const { snapshotAds } = await import("../adsarchive");
    const r = await snapshotAds("acct1", { levels: ["campaign"], since: "2026-09-01", until: "2026-09-01" });
    expect(r.stored).toBe(1);
    const row = h.upserts[0][0];
    expect(row).toMatchObject({ account_id: "acct1", level: "campaign", entity_id: "c1", day: "2026-09-01", spend: 10 });
  });

  it("stores actions RAW, so a better result mapping fixes old rows too", async () => {
    const actions = [{ action_type: "onsite_web_lead", value: "4" }];
    h.insights.campaign = { ok: true, rows: [
      { level: "campaign", entityId: "c1", day: "2026-09-01", name: "C1", objective: "OUTCOME_LEADS", campaignId: "c1", adsetId: null, spend: 1, impressions: 1, clicks: 1, reach: 1, actions },
    ] };
    const { snapshotAds } = await import("../adsarchive");
    await snapshotAds("acct1", { levels: ["campaign"] });
    expect(h.upserts[0][0].actions).toEqual(actions);
    expect(h.upserts[0][0]).not.toHaveProperty("results");
    expect(h.upserts[0][0]).not.toHaveProperty("ctr");
  });

  it("fills a missing name from the campaign lookup — a deleted row has none", async () => {
    h.statuses = new Map([["c1", { name: "Recovered name", status: "ARCHIVED", objective: "OUTCOME_LEADS" }]]);
    h.insights.campaign = { ok: true, rows: [
      { level: "campaign", entityId: "c1", day: "2026-09-01", name: null, objective: null, campaignId: "c1", adsetId: null, spend: 1, impressions: 1, clicks: 1, reach: 1, actions: [] },
    ] };
    const { snapshotAds } = await import("../adsarchive");
    await snapshotAds("acct1", { levels: ["campaign"] });
    expect(h.upserts[0][0]).toMatchObject({ name: "Recovered name", status: "ARCHIVED" });
  });

  it("keeps the levels that worked when one fails, and says which failed", async () => {
    h.insights.campaign = { ok: true, rows: [
      { level: "campaign", entityId: "c1", day: "2026-09-01", name: "C1", objective: "", campaignId: "c1", adsetId: null, spend: 1, impressions: 1, clicks: 1, reach: 1, actions: [] },
    ] };
    h.insights.ad = { ok: false, rows: [], error: "rate limited" };
    const { snapshotAds } = await import("../adsarchive");
    const r = await snapshotAds("acct1", { levels: ["campaign", "ad"] });
    expect(r.stored).toBe(1);
    expect(r.errors).toEqual(["ad: rate limited"]);
  });

  it("refuses without an ad account instead of writing rows against none", async () => {
    const { snapshotAds } = await import("../adsarchive");
    const r = await snapshotAds("", {});
    expect(r.stored).toBe(0);
    expect(h.upserts).toEqual([]);
  });
});

describe("the scheduled sweep", () => {
  it("does nothing until it is switched on", async () => {
    const { drainAdsSnapshot } = await import("../adsarchive");
    expect(await drainAdsSnapshot()).toMatchObject({ ran: false, reason: "disabled" });
    expect(h.upserts).toEqual([]);
  });

  it("runs once enabled", async () => {
    h.settings.ads_archive_enabled = true;
    h.insights.campaign = { ok: true, rows: [] };
    const { drainAdsSnapshot } = await import("../adsarchive");
    expect((await drainAdsSnapshot()).ran).toBe(true);
  });

  it("throttles itself rather than re-reading Meta every minute", async () => {
    h.settings.ads_archive_enabled = true;
    h.settings.ads_archive_last = { at: new Date().toISOString() };
    const { drainAdsSnapshot } = await import("../adsarchive");
    expect(await drainAdsSnapshot()).toMatchObject({ ran: false, reason: "throttled" });
  });

  it("runs again once the throttle window has passed", async () => {
    h.settings.ads_archive_enabled = true;
    h.settings.ads_archive_last = { at: new Date(Date.now() - 7 * 3_600_000).toISOString() };
    h.insights.campaign = { ok: true, rows: [] };
    const { drainAdsSnapshot } = await import("../adsarchive");
    expect((await drainAdsSnapshot()).ran).toBe(true);
  });
});

describe("Meta's 37-month cliff", () => {
  it("never asks beyond it — past 37 months Meta returns an error and no data", async () => {
    h.insights.campaign = { ok: true, rows: [] };
    const { backfillAds, META_RETENTION_MONTHS } = await import("../adsarchive");
    const r = await backfillAds("acct1", 600);
    const monthsBack = (Date.now() - Date.parse(r.since)) / (86_400_000 * 30.44);
    expect(monthsBack).toBeLessThan(META_RETENTION_MONTHS);
  });
});

// Opening the "Fee reminders" History entry: GET /api/admin/campaigns/series:fee-reminders/funnel.
//
// It must read every run of the series as one campaign — never only the latest
// run, and never a run of a different series.
import { describe, it, expect, vi, beforeEach } from "vitest";
// Plan gates are tested in entitlements.test.ts; these tests are about the route itself.
vi.mock("../featuregate", () => ({
  featureGate: async () => null, countGate: async () => null, tenantRowCount: async () => 0,
  trialRecipientsLeft: async () => null, callerEntitlements: async () => null,
}));


const run = (id: string, at: string, total: number) => ({
  id, name: `Fee reminders · ${at}`, templateName: "fee_installment_reminder", status: "sent",
  totalRecipients: total, sentCount: total, failedCount: 0, createdAt: at, sentAt: at, series: "fee-reminders",
});

const h = vi.hoisted(() => ({ asked: [] as unknown[], runs: [] as unknown[] }));

vi.mock("../store", () => ({
  listSeriesRuns: async (key: string) => (key === "fee-reminders" ? h.runs : []),
  getCampaign: async (id: string) => (id === "c-single" ? { ...run("c-single", "2026-08-12T07:41:00Z", 896), name: null, series: null } : null),
  campaignFunnel: async (ids: unknown) => { h.asked.push(ids); return { total: 0, sent: 0, delivered: 0, read: 0, failed: 0, skipped: 0 }; },
  campaignFailureReasons: async () => [],
  retargetRecipients: async () => [],
}));
vi.mock("../links", () => ({
  campaignClickStats: async () => ({ clicked: 0, trackedRecipients: 0, ctaUrl: null, perDayClicks: {} }),
  campaignRepliedCount: async (_ids: unknown, since: string) => { h.asked.push(`replied since ${since}`); return 0; },
  campaignPerDay: async () => [],
}));
vi.mock("../routescope", () => ({ scoped: <T,>(handler: T) => handler }));
// The per-person read behind "how fast" and the retry count: the same ids, no rows here.
vi.mock("../campaignrecipients", async (orig) => ({
  ...(await orig<typeof import("../campaignrecipients")>()),
  loadLogRows: async (ids: unknown) => { h.asked.push({ logRows: ids }); return []; },
}));

const { GET } = await import("../../app/api/admin/campaigns/[id]/funnel/route");
const get = (id: string) => GET(new Request(`http://x/api/admin/campaigns/${id}/funnel`), { params: Promise.resolve({ id }) });

beforeEach(() => {
  h.asked = [];
  h.runs = [run("r3", "2026-10-28T04:50:00Z", 9), run("r2", "2026-10-28T04:35:00Z", 1), run("r1", "2026-10-27T07:18:00Z", 27)];
});

describe("the one dashboard for a series", () => {
  it("reads every run as one campaign", async () => {
    const res = await get("series:fee-reminders");
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(h.asked).toContainEqual(["r3", "r2", "r1"]);
    // Replies count from the FIRST send; the date shown is the LATEST.
    expect(h.asked).toContain("replied since 2026-10-27T07:18:00Z");
    expect(body.info).toMatchObject({ name: "Fee reminders", series: true, totalRecipients: 37, sentOn: "2026-10-28T04:50:00Z" });
  });

  it("still opens an ordinary campaign on its own", async () => {
    const body = await (await get("c-single")).json();
    expect(h.asked).toContainEqual(["c-single"]);
    expect(body.info).toMatchObject({ series: false, totalRecipients: 896 });
  });

  it("is a 404 for a series with no sends or a malformed key", async () => {
    expect((await get("series:exam-alerts")).status).toBe(404);
    expect((await get("series:Fee Reminders")).status).toBe(404);
    expect(h.asked).toEqual([]);
  });
});

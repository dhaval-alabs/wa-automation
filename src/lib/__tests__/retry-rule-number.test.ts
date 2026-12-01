// "Retry failed" on a rule's History entry (1 Dec): it must send from the number
// the RULE sends from. A rule's History entry is only an analytics anchor and
// carries no number of its own; the retry fell back to the default number, on a
// different WhatsApp account, where the rule's template does not exist (#132001),
// and 0 were sent.
import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("../featuregate", () => ({ featureGate: async () => null, trialRecipientsLeft: async () => null }));
vi.mock("../routescope", () => ({ scoped: <T,>(handler: T) => handler }));
vi.mock("../auth", () => ({ requireAdmin: async () => true, currentUser: async () => ({ name: "Admin" }) }));
vi.mock("../team", () => ({ logActivity: async () => {} }));
vi.mock("../tenantstore", () => ({ callerTenantId: () => "t1" }));

const h = vi.hoisted(() => ({ sentWith: [] as unknown[], campaign: {} as Record<string, unknown>, ruleChannel: null as string | null }));

vi.mock("../campaignscope", () => ({
  scopeFor: async () => ({ key: "c-rule", ids: ["c-rule"], repliedSince: "2026-11-27T07:16:00Z", retryGroup: false, info: { name: "API rule: finish registration", templateName: "mc_complete_registration", sentOn: "", status: "sent", totalRecipients: 0, series: false } }),
}));
vi.mock("../campaignrecipients", async (orig) => ({
  ...(await orig<typeof import("../campaignrecipients")>()),
  loadLogRows: async () => [{ campaign_id: "c-rule", phone: "919800000001", recipient_name: "A", status: "failed", error_detail: "(#131049) This message was not delivered to maintain healthy ecosystem engagement.", sent_at: "2026-11-28T05:00:00Z", delivered_at: null, read_at: null }],
}));
vi.mock("../store", () => ({ getCampaign: async () => h.campaign, optoutSet: async () => new Set<string>() }));
vi.mock("../apirules", () => ({ ruleChannelForCampaign: async (id: string) => (id === "c-rule" ? h.ruleChannel : null) }));
vi.mock("../broadcast", () => ({
  BroadcastError: class extends Error {},
  runBroadcast: async (input: { channelId: string | null }) => { h.sentWith.push(input.channelId); return { sent: 1, failed: 0, totalRecipients: 1 }; },
}));
vi.mock("../supabase", () => {
  return { db: () => ({ from: () => ({ update: () => ({ eq: async () => ({ error: null }) }), select: () => ({ eq: () => ({ in: async () => ({ data: [] }) }) }) }) }) };
});

const { POST } = await import("../../app/api/admin/campaigns/[id]/retry-failed/route");
const post = () => POST(new Request("http://x"), { params: Promise.resolve({ id: "c-rule" }) });
const base = { id: "c-rule", name: "API rule: finish registration", templateName: "mc_complete_registration", languageCode: "en", variables: [], headerImageUrl: null, replyFlowId: null, series: null };

beforeEach(() => { h.sentWith = []; h.ruleChannel = null; });

describe("which number a retry sends from", () => {
  it("a rule's History entry (no number of its own): the number the rule sends from", async () => {
    h.campaign = { ...base, channelId: null };
    h.ruleChannel = "ch-masterclass";
    const res = await post();
    expect(res.status).toBe(200);
    expect(h.sentWith).toEqual(["ch-masterclass"]);
  });
  it("a broadcast keeps its own number", async () => {
    h.campaign = { ...base, channelId: "ch-own" };
    h.ruleChannel = "ch-masterclass";
    await post();
    expect(h.sentWith).toEqual(["ch-own"]);
  });
  it("neither: the default number, as before", async () => {
    h.campaign = { ...base, channelId: null };
    await post();
    expect(h.sentWith).toEqual([null]);
  });
});

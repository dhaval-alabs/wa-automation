// "Retry failed" on a rule's History entry (1 Dec). A rule's message is built per
// person when the rule fires: their own values ({{contact.name}}, the session
// title...) and the session's image are resolved then and kept on the rule send.
// The History entry only holds the rule's PLACEHOLDERS and no number or image, so
// a retry built from it went first from the wrong number (#132001) and then with
// "{{contact.name}}" as a value and no image (#132012), to everyone, 3 times.
// A rule's failures now go back through the rule: same number, same values, same
// image and consent checks, logged under the same History entry.
import { describe, it, expect, vi, beforeEach } from "vitest";
import { latestRuleSendPerPerson } from "../apirules-retry";

vi.mock("../featuregate", () => ({ featureGate: async () => null, trialRecipientsLeft: async () => null }));
vi.mock("../routescope", () => ({ scoped: <T,>(handler: T) => handler }));
vi.mock("../auth", () => ({ requireAdmin: async () => true, currentUser: async () => ({ name: "Admin" }) }));
vi.mock("../team", () => ({ logActivity: async () => {} }));
vi.mock("../tenantstore", () => ({ callerTenantId: () => "t1" }));
// Nobody still queued. (A failed lookup fails the retry: it could otherwise send someone it twice.)
vi.mock("../sendprogress", () => ({ waitingPhones: async () => new Set<string>() }));

const h = vi.hoisted(() => ({
  broadcastCalls: 0, requeued: [] as string[][], rule: null as null | { id: string; active: boolean }, missing: 0,
}));

vi.mock("../campaignscope", () => ({
  scopeFor: async () => ({ key: "series:retry-f875e28c54ca", ids: ["c-rule", "c-retry"], repliedSince: "", retryGroup: true, info: { name: "API rule: finish registration", templateName: "mc_complete_registration", sentOn: "", status: "sent", totalRecipients: 0, series: true } }),
}));
const fail = (campaign_id: string, phone: string, error_detail: string) => ({ campaign_id, phone, recipient_name: "", status: "failed", error_detail, sent_at: "2026-12-01T06:34:00Z", delivered_at: null, read_at: null });
vi.mock("../campaignrecipients", async (orig) => ({
  ...(await orig<typeof import("../campaignrecipients")>()),
  loadLogRows: async () => [
    fail("c-rule", "919800000001", "(#131049) This message was not delivered to maintain healthy ecosystem engagement."),
    fail("c-retry", "919800000002", "(#132012) Parameter format does not match format in the created template"),
    fail("c-rule", "919800000003", "(#131026) Message undeliverable"),
  ],
}));
vi.mock("../store", () => ({ getCampaign: async (id: string) => ({ id, name: "Invite", templateName: "invite", languageCode: "en", variables: [], headerImageUrl: null, replyFlowId: null, channelId: "ch-own", series: "retry-f875e28c54ca" }), optoutSet: async () => new Set<string>() }));
vi.mock("../apirules-retry", async (orig) => ({
  ...(await orig<typeof import("../apirules-retry")>()),
  ruleForCampaigns: async () => h.rule,
  requeueRuleSends: async (_rule: unknown, phones: string[]) => { h.requeued.push(phones); return { queued: phones.length - h.missing, missing: h.missing }; },
}));
vi.mock("../broadcast", () => ({
  BroadcastError: class extends Error {},
  runBroadcast: async () => { h.broadcastCalls++; return { sent: 1, failed: 0, totalRecipients: 1 }; },
}));
vi.mock("../supabase", () => ({ db: () => ({ from: () => ({ update: () => ({ eq: async () => ({ error: null }) }), select: () => ({ eq: () => ({ in: async () => ({ data: [] }) }) }) }) }) }));

const { POST } = await import("../../app/api/admin/campaigns/[id]/retry-failed/route");
const post = () => POST(new Request("http://x"), { params: Promise.resolve({ id: "c-rule" }) });

beforeEach(() => { h.broadcastCalls = 0; h.requeued = []; h.rule = null; h.missing = 0; });

describe("retrying a rule's messages", () => {
  it("goes back through the rule for everyone a retry can fix, never as a broadcast", async () => {
    h.rule = { id: "r1", active: true };
    const res = await post();
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(h.broadcastCalls).toBe(0);
    expect(h.requeued).toEqual([["919800000001", "919800000002"]]);   // not the one who isn't on WhatsApp
    expect(body).toMatchObject({ totalRecipients: 2, dashboardId: "series:retry-f875e28c54ca" });
  });
  it("says who could not be retried because the rule never messaged them", async () => {
    h.rule = { id: "r1", active: true };
    h.missing = 1;
    const body = await (await post()).json();
    expect(body.totalRecipients).toBe(1);
    expect(body.errors[0]).toMatch(/1 had no earlier message from this rule/);
  });
  it("refuses while the rule is switched off: it would only cancel them", async () => {
    h.rule = { id: "r1", active: false };
    const res = await post();
    expect(res.status).toBe(409);
    expect(h.requeued).toEqual([]);
  });
  it("an ordinary broadcast still retries as a broadcast", async () => {
    await post();
    expect(h.broadcastCalls).toBeGreaterThan(0);
    expect(h.requeued).toEqual([]);
  });
});

describe("the send a retry copies", () => {
  it("is each person's latest one from this rule, with its values", () => {
    const rows = [
      { phone: "919800000001", recipient_name: "A", variables: ["A", "Old title", "1 Nov"], payload: { s: 1 }, created_at: "2026-11-01T00:00:00Z" },
      { phone: "919800000001", recipient_name: "A", variables: ["A", "New title", "13 Dec"], payload: { s: 2 }, created_at: "2026-11-28T00:00:00Z" },
      { phone: "919800000002", recipient_name: "B", variables: ["B", "T", "D"], payload: {}, created_at: "2026-11-28T00:00:00Z" },
    ];
    const m = latestRuleSendPerPerson(rows, ["+91 98000 00001", "919800000009"]);
    expect([...m.keys()]).toEqual(["9800000001"]);
    expect(m.get("9800000001")!.variables).toEqual(["A", "New title", "13 Dec"]);
  });
});

// One broadcast, each recipient's own values.
//
// A broadcast used to fill a template's variables once for everyone, with only
// {name} swapped per person. Fee reminders need each student's own amount,
// Installment ID and due date in the SAME broadcast, so that one sheet sync is
// one entry in History instead of one entry per student. A recipient may now
// carry its own `variables`; one that does not gets the campaign's, exactly as
// before.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const optoutSet = vi.fn(async () => new Set<string>());
const insertLog = vi.fn(async (_rows: unknown[]) => undefined);
const fakeDb = {
  from() {
    return {
      select() { return { eq() { return { maybeSingle: async () => ({ data: { category: "UTILITY" }, error: null }) }; } }; },
      upsert() { return { then: (ok: () => void) => { ok(); } }; },
    };
  },
};
vi.mock("../store", () => ({ insertLog, optoutSet }));
vi.mock("../audience", () => ({ consentMissing: async () => new Set<string>() }));
vi.mock("../supabase", () => ({ db: () => fakeDb }));
vi.mock("../links", () => ({ getTrackedUrls: async () => [], mintLinks: async () => [] }));
vi.mock("../leadsquared", () => ({ enqueueCrmSyncBatch: async () => undefined }));

const { sendCampaign } = await import("../whatsapp");

const BODY = "Hello {{1}}, your installment of Rs. {{2}} (Installment ID {{3}}) was due on {{4}}.";
const sent: { to: string; params: string[] }[] = [];

beforeEach(() => {
  vi.clearAllMocks();
  sent.length = 0;
  process.env.META_WA_ACCESS_TOKEN = "tok";
  process.env.META_WA_PHONE_NUMBER_ID = "pnid";
  process.env.META_WA_WABA_ID = "waba";
  vi.stubGlobal("fetch", vi.fn(async (url: unknown, init?: { body?: string }) => {
    if (String(url).includes("message_templates")) {
      return { ok: true, status: 200, json: async () => ({ data: [{ name: "fee_installment_reminder", language: "en", category: "UTILITY", components: [{ type: "BODY", text: BODY }] }] }) } as unknown as Response;
    }
    const b = JSON.parse(init?.body ?? "{}");
    const body = (b.template?.components ?? []).find((c: { type: string }) => c.type === "body");
    sent.push({ to: b.to, params: (body?.parameters ?? []).map((p: { text: string }) => p.text) });
    return { ok: true, status: 200, json: async () => ({ messages: [{ id: "wamid.T" }] }) } as unknown as Response;
  }));
});
afterEach(() => vi.unstubAllGlobals());

describe("sendCampaign with per-recipient variables", () => {
  it("fills each recipient's own values in one broadcast", async () => {
    const r = await sendCampaign({
      campaignId: "c1", templateName: "fee_installment_reminder", languageCode: "en", variables: [],
      recipients: [
        { phone: "919876500001", fullName: "Asha Verma", variables: ["Asha", "19,080", "10001", "12 Oct 2026"] },
        { phone: "919876500002", fullName: "Rahul Mehta", variables: ["Rahul", "29,000", "10002", "12 Oct 2026"] },
      ],
    });
    expect(r.sentCount).toBe(2);
    expect(sent).toEqual([
      { to: "919876500001", params: ["Asha", "19,080", "10001", "12 Oct 2026"] },
      { to: "919876500002", params: ["Rahul", "29,000", "10002", "12 Oct 2026"] },
    ]);
  });

  it("a recipient without its own values gets the campaign's, with {name} swapped as before", async () => {
    await sendCampaign({
      campaignId: "c2", templateName: "fee_installment_reminder", languageCode: "en",
      variables: ["{name}", "1,000", "X", "1 Jan 2027"],
      recipients: [
        { phone: "919876500003", fullName: "Kiran Rao" },
        { phone: "919876500004", fullName: "Meera Iyer", variables: ["{name}", "2,000", "Y", "2 Jan 2027"] },
      ],
    });
    expect(sent).toEqual([
      { to: "919876500003", params: ["Kiran", "1,000", "X", "1 Jan 2027"] },
      { to: "919876500004", params: ["Meera", "2,000", "Y", "2 Jan 2027"] },
    ]);
  });
});

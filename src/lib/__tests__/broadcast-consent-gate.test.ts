import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

// The opt-in gate on template broadcasts.
//
// Meta requires opt-in BEFORE a MARKETING template and exposes no API to check
// whether a number consented — so the record has to be ours (contacts.optin_at
// + wa_consent_log, migration 0071) and the gate has to run at the single place
// every broadcast funnels through: sendCampaign.
//
// Two properties matter and pull in opposite directions:
//   * a MARKETING send must never reach someone with no opt-in on record;
//   * a UTILITY / AUTHENTICATION send (an OTP, an order update) must NOT be
//     gated on marketing consent, or password resets stop working.

const consentMissing = vi.fn(async (_phones: string[]) => new Set<string>());
const optoutSet = vi.fn(async () => new Set<string>());
const insertLog = vi.fn(async (_rows: unknown[]) => undefined);
// Meta's template list, served through the fetch stub so the module's REAL
// fetchTemplates runs. (vi.spyOn on the namespace does not rebind an internal
// call — templateCategory calls the local binding, so a namespace spy is
// silently ignored and the untouched real function runs instead.)
let metaTemplates: { name: string; category: string }[] | "error" = [];

// wa_template_meta lookup + write-back for the cached category.
let cachedCategory: string | null = null;
const upsertSpy = vi.fn();
const fakeDb = {
  from() {
    return {
      select() {
        return {
          eq() { return { maybeSingle: async () => ({ data: cachedCategory ? { category: cachedCategory } : null, error: null }) }; },
        };
      },
      upsert(row: Record<string, unknown>) {
        upsertSpy(row);
        return { then: (ok: () => void) => { ok(); } };
      },
    };
  },
};

vi.mock("../store", () => ({ insertLog, optoutSet }));
vi.mock("../audience", () => ({ consentMissing }));
vi.mock("../supabase", () => ({ db: () => fakeDb }));
vi.mock("../links", () => ({ getTrackedUrls: async () => [], mintLinks: async () => [] }));
vi.mock("../leadsquared", () => ({ enqueueCrmSyncBatch: async () => undefined }));

const { sendCampaign } = await import("../whatsapp");

const RECIPIENTS = [
  { phone: "919000000001", fullName: "Consented Person" },
  { phone: "919000000002", fullName: "No Opt-in Person" },
];

/**
 * Template-list reads answer from `metaTemplates`; every message send succeeds —
 * so the counts reflect the gate and nothing else.
 */
function stubMetaOk() {
  vi.stubGlobal("fetch", vi.fn(async (url: unknown) => {
    if (String(url).includes("message_templates")) {
      if (metaTemplates === "error") return { ok: false, status: 500, json: async () => ({ error: { message: "down" } }) } as unknown as Response;
      return { ok: true, status: 200, json: async () => ({ data: metaTemplates }) } as unknown as Response;
    }
    return { ok: true, status: 200, json: async () => ({ messages: [{ id: "wamid.TEST" }] }) } as unknown as Response;
  }));
}
// Rows are saved one at a time as each send returns (send-log-before-callback.test.ts),
// so the log is every row saved since the last clearAllMocks.
const logged = () => insertLog.mock.calls.flatMap(c => c[0] as unknown[]) as { phone: string; status: string; errorDetail?: string }[];

describe("sendCampaign opt-in gate", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    cachedCategory = null;
    metaTemplates = [];
    process.env.META_WA_ACCESS_TOKEN = "tok";
    process.env.META_WA_PHONE_NUMBER_ID = "pnid";
    process.env.META_WA_WABA_ID = "waba";
    optoutSet.mockResolvedValue(new Set<string>());
    consentMissing.mockResolvedValue(new Set<string>());
    stubMetaOk();
  });
  afterEach(() => vi.unstubAllGlobals());

  it("skips a MARKETING send to anyone with no opt-in, and says why", async () => {
    cachedCategory = "MARKETING";
    consentMissing.mockResolvedValue(new Set(["9000000002"]));   // keyed on last 10 digits

    const r = await sendCampaign({
      campaignId: "c1", templateName: "offer_june", languageCode: "en_US",
      variables: [], recipients: RECIPIENTS,
    });

    expect(r.sentCount).toBe(1);
    expect(r.skippedCount).toBe(1);
    expect(r.failedCount).toBe(0);          // a skip is a decision, not a failure
    const rows = logged();
    expect(rows.find(x => x.phone === "919000000002")).toMatchObject({
      status: "skipped", errorDetail: "no opt-in on record",
    });
    expect(rows.find(x => x.phone === "919000000001")?.status).toBe("sent");
  });

  it("does NOT gate a UTILITY template — an OTP must still go out", async () => {
    cachedCategory = "UTILITY";
    consentMissing.mockResolvedValue(new Set(["9000000002"]));

    const r = await sendCampaign({
      campaignId: "c2", templateName: "order_update", languageCode: "en_US",
      variables: [], recipients: RECIPIENTS,
    });

    expect(r.sentCount).toBe(2);
    expect(r.skippedCount).toBe(0);
    // The gate must not even be consulted for a non-marketing category.
    expect(consentMissing).not.toHaveBeenCalled();
  });

  it("does NOT gate AUTHENTICATION templates", async () => {
    cachedCategory = "AUTHENTICATION";
    consentMissing.mockResolvedValue(new Set(["9000000001", "9000000002"]));
    const r = await sendCampaign({
      campaignId: "c3", templateName: "otp_login", languageCode: "en_US",
      variables: [], recipients: RECIPIENTS,
    });
    expect(r.sentCount).toBe(2);
  });

  it("treats an UNKNOWN category as marketing — fail closed", async () => {
    // Meta unreachable and nothing cached. Guessing "not marketing" would send
    // unconsented marketing; guessing "marketing" only holds back recipients who
    // have no consent record anyway, so closed is the safe default.
    cachedCategory = null;
    metaTemplates = "error";                       // Meta genuinely unreachable
    consentMissing.mockResolvedValue(new Set(["9000000002"]));

    const r = await sendCampaign({
      campaignId: "c4", templateName: "mystery", languageCode: "en_US",
      variables: [], recipients: RECIPIENTS,
    });
    expect(r.skippedCount).toBe(1);
    expect(r.sentCount).toBe(1);
  });

  it("resolves the category from Meta once and caches it", async () => {
    cachedCategory = null;
    metaTemplates = [{ name: "promo", category: "MARKETING" }];
    consentMissing.mockResolvedValue(new Set());

    await sendCampaign({
      campaignId: "c5", templateName: "promo", languageCode: "en_US",
      variables: [], recipients: [RECIPIENTS[0]],
    });
    expect(upsertSpy).toHaveBeenCalledWith(expect.objectContaining({
      template_name: "promo", category: "MARKETING",
    }));
  });

  it("still suppresses opt-outs, independently of consent", async () => {
    // Both checks must hold: consent granted does not override a STOP request.
    cachedCategory = "MARKETING";
    optoutSet.mockResolvedValue(new Set(["9000000001"]));
    consentMissing.mockResolvedValue(new Set());

    const r = await sendCampaign({
      campaignId: "c6", templateName: "offer", languageCode: "en_US",
      variables: [], recipients: RECIPIENTS,
    });
    expect(r.skippedCount).toBe(1);
    expect(logged().find(x => x.phone === "919000000001")).toMatchObject({
      status: "skipped", errorDetail: "opted out",
    });
  });

  it("holds back a MARKETING send when the opt-in lookup fails, and says why", async () => {
    // If the gate itself errors we cannot tell consented from unconsented, and
    // sending to everyone is exactly the mistake the gate exists to prevent.
    // Held back, not dropped silently: every row is logged as skipped with the
    // reason, and the campaign report carries it.
    cachedCategory = "MARKETING";
    consentMissing.mockRejectedValue(new Error("db down"));

    const r = await sendCampaign({
      campaignId: "c7", templateName: "offer", languageCode: "en_US",
      variables: [], recipients: RECIPIENTS,
    });
    expect(r.sentCount).toBe(0);
    expect(r.skippedCount).toBe(2);
    expect(r.skipReasons).toEqual(["2 opt-in check failed"]);
    expect(logged().every(x => x.status === "skipped" && x.errorDetail === "opt-in check failed")).toBe(true);
  });

  it("a failed opt-in lookup does not touch a UTILITY send", async () => {
    cachedCategory = "UTILITY";
    consentMissing.mockRejectedValue(new Error("db down"));
    const r = await sendCampaign({
      campaignId: "c8", templateName: "order_update", languageCode: "en_US",
      variables: [], recipients: RECIPIENTS,
    });
    expect(r.sentCount).toBe(2);
  });
});

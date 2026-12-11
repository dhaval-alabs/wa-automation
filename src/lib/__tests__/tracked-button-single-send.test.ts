// A template whose link button is tracked ({SITE}/r/{{1}}) — click tracking or
// a "Personal chat" button — needs a code for that button on EVERY send, or
// Meta refuses the message for a missing parameter.
//
// Broadcasts minted one; single sends (drips, flows, follow-ups, the inbox,
// the CRM's Send WhatsApp) sent nothing, so such a template failed outside a
// broadcast. And a test send passed "0", which opens the site rather than the
// chat being tested. Both now mint a real code, with no campaign.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const h = vi.hoisted(() => ({
  tracked: [] as { index: number; url: string }[],
  minted: [] as { campaignId: string | null; phone: string; tracked: unknown }[],
  mintFails: false,
}));

const fakeDb = {
  from() {
    return {
      select() { return { eq() { return { maybeSingle: async () => ({ data: { category: "UTILITY" }, error: null }) }; }, in: async () => ({ data: [], error: null }) }; },
      upsert() { return { then: (ok: () => void) => { ok(); } }; },
    };
  },
};
vi.mock("../store", () => ({ insertLog: async () => undefined, optoutSet: async () => new Set<string>() }));
vi.mock("../audience", () => ({ consentMissing: async () => new Set<string>() }));
vi.mock("../supabase", () => ({ db: () => fakeDb }));
vi.mock("../tenantfilter", () => ({ ownRows: <Q,>(q: Q) => q }));
vi.mock("../leadsquared", () => ({ enqueueCrmSyncBatch: async () => undefined }));
vi.mock("../links", () => ({
  getTrackedUrls: async () => h.tracked,
  mintLinks: async (p: { campaignId: string | null; phone: string; tracked: { index: number }[] }) => {
    h.minted.push(p);
    if (h.mintFails) throw new Error("insert failed");
    return p.tracked.map(t => ({ index: t.index, code: `code${t.index}` }));
  },
}));

const { sendTemplateSingle, sendTemplateTest } = await import("../whatsapp");

const sent: { to: string; components: { type: string; sub_type?: string; index?: string; parameters?: { text: string }[] }[] }[] = [];

beforeEach(() => {
  sent.length = 0; h.minted.length = 0; h.mintFails = false;
  h.tracked = [{ index: 1, url: "personal-chat:Hi" }];
  process.env.META_WA_ACCESS_TOKEN = "tok";
  process.env.META_WA_PHONE_NUMBER_ID = "pnid";
  process.env.META_WA_WABA_ID = "waba";
  vi.stubGlobal("fetch", vi.fn(async (url: unknown, init?: { body?: string }) => {
    if (String(url).includes("message_templates")) {
      return { ok: true, status: 200, json: async () => ({ data: [{ name: "talk", language: "en", category: "UTILITY", components: [{ type: "BODY", text: "Hi {{1}}" }] }] }) } as unknown as Response;
    }
    const b = JSON.parse(init?.body ?? "{}");
    sent.push({ to: b.to, components: b.template?.components ?? [] });
    return { ok: true, status: 200, json: async () => ({ messages: [{ id: "wamid.T" }] }) } as unknown as Response;
  }));
});
afterEach(() => vi.unstubAllGlobals());

const buttonParam = () => sent[0].components.find(c => c.type === "button");

describe("single sends of a template with a tracked button", () => {
  it("mint a code for the button, with no campaign", async () => {
    const r = await sendTemplateSingle("+91 98111 12222", "talk", "en", ["Asha"]);
    expect(r.id).toBe("wamid.T");
    expect(h.minted).toEqual([{ campaignId: null, phone: "919811112222", tracked: h.tracked }]);
    expect(buttonParam()).toEqual({ type: "button", sub_type: "url", index: "1", parameters: [{ type: "text", text: "code1" }] });
  });

  it("still go out if the code can't be saved", async () => {
    h.mintFails = true;
    const r = await sendTemplateSingle("919811112222", "talk", "en", ["Asha"]);
    expect(r.id).toBe("wamid.T");
    expect(buttonParam()?.parameters).toEqual([{ type: "text", text: "0" }]);
  });

  it("leave a template without one exactly as before", async () => {
    h.tracked = [];
    await sendTemplateSingle("919811112222", "talk", "en", ["Asha"]);
    expect(h.minted).toEqual([]);
    expect(buttonParam()).toBeUndefined();
  });
});

describe("a test send of a template with a tracked button", () => {
  it("gets a real code, so tapping it in the test does what it will do for real", async () => {
    await sendTemplateTest({ phone: "919811112222", templateName: "talk", languageCode: "en", variables: ["Asha"] });
    expect(h.minted).toEqual([{ campaignId: null, phone: "919811112222", tracked: h.tracked }]);
    expect(buttonParam()?.parameters).toEqual([{ type: "text", text: "code1" }]);
  });
});

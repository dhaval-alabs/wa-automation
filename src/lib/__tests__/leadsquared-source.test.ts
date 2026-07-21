import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { pushWaActivity } from "../leadsquared";

// Ad-origin attribution: a WhatsApp chat opened from a paid-ad tracked link
// (Handle Hub [ref:CODE]) must create its CRM lead under that source's label
// (e.g. "ppc-whatsapp") — not the generic "WhatsApp" — so the marketing
// dashboard's ppc-whatsapp row stops reading 0. Organic chats stay "WhatsApp",
// and an EXISTING lead's source is never overwritten.
describe("pushWaActivity lead source attribution", () => {
  const calls: { url: string; body?: string }[] = [];
  // No existing lead → RetrieveLeadByPhoneNumber returns []; Lead.Capture succeeds.
  function stubNewLead() {
    calls.length = 0;
    vi.stubGlobal("fetch", vi.fn(async (url: unknown, opts?: { body?: string }) => {
      calls.push({ url: String(url), body: opts?.body });
      if (String(url).includes("RetrieveLeadByPhoneNumber")) return { ok: true, json: async () => [] } as unknown as Response;
      return { ok: true, json: async () => ({ Message: { Id: "NEW" } }), text: async () => "" } as unknown as Response;
    }));
  }

  beforeEach(() => {
    process.env.LSQ_ACCESS_KEY = "ak";
    process.env.LSQ_SECRET_KEY = "sk";
    process.env.LSQ_API_HOST = "https://api-test.leadsquared.com";
    process.env.LSQ_ACTIVITY_CODE = "210";
    delete process.env.LSQ_AUTOCREATE_LEADS;   // defaults ON
  });
  afterEach(() => vi.unstubAllGlobals());

  const captureBody = () => JSON.parse(calls.find(c => c.url.includes("Lead.Capture"))!.body!);

  it("stamps the ad source on a NEW lead when one is supplied", async () => {
    stubNewLead();
    await pushWaActivity({ phone: "+919000000001", direction: "inbound", body: "hi", via: "lead", source: "ppc-whatsapp" });
    expect(captureBody()).toContainEqual({ Attribute: "Source", Value: "ppc-whatsapp" });
  });

  it("defaults a NEW lead to \"WhatsApp\" when no source is supplied (organic)", async () => {
    stubNewLead();
    await pushWaActivity({ phone: "+919000000002", direction: "inbound", body: "hi", via: "lead" });
    expect(captureBody()).toContainEqual({ Attribute: "Source", Value: "WhatsApp" });
  });

  it("never creates (or re-sources) when the lead already exists", async () => {
    calls.length = 0;
    vi.stubGlobal("fetch", vi.fn(async (url: unknown, opts?: { body?: string }) => {
      calls.push({ url: String(url), body: opts?.body });
      if (String(url).includes("RetrieveLeadByPhoneNumber")) return { ok: true, json: async () => [{ ProspectID: "EXIST" }] } as unknown as Response;
      return { ok: true, json: async () => ({ Status: "Success" }), text: async () => "" } as unknown as Response;
    }));
    await pushWaActivity({ phone: "+919000000003", direction: "inbound", body: "hi", via: "lead", source: "ppc-whatsapp" });
    expect(calls.find(c => c.url.includes("Lead.Capture"))).toBeFalsy();   // source untouched
    expect(calls.find(c => c.url.includes("ProspectActivity.svc/Create"))).toBeTruthy();
  });
});

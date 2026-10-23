// Writing one field on a LeadSquared lead.
//
// This is how a drip response reaches the counsellor's workflow (29 Sep
// meeting). The failure mode that matters is quiet: LeadSquared answers
// HTTP 200 for an attribute name it does not recognise and changes nothing,
// so a wrong or blank attribute looks exactly like a successful write.
//
// Found by mutation testing — the handoff tests mock setLeadField away, so
// nothing exercised its own guard.
import { describe, it, expect, vi, beforeEach } from "vitest";

const sent: { url: string; body: unknown }[] = [];
let httpOk = true;

vi.mock("../extfetch", () => ({
  extFetch: async (url: string, init?: { body?: string }) => {
    sent.push({ url, body: init?.body ? JSON.parse(init.body) : null });
    return { ok: httpOk, status: httpOk ? 200 : 500, text: async () => "" };
  },
}));

beforeEach(() => {
  sent.length = 0; httpOk = true;
  process.env.LSQ_ACCESS_KEY = "ak";
  process.env.LSQ_SECRET_KEY = "sk";
  process.env.LSQ_API_HOST = "https://api-test.leadsquared.com";
  process.env.LSQ_ACTIVITY_CODE = "100";
  vi.resetModules();
});

const load = async () => (await import("../leadsquared")).setLeadField;

describe("setLeadField", () => {
  it("sends the attribute and value as Lead.Update expects", async () => {
    const setLeadField = await load();
    const ok = await setLeadField("L1", "mx_RNR_Response", "Asked for a call now");
    expect(ok).toBe(true);
    expect(sent).toHaveLength(1);
    expect(sent[0].body).toEqual([{ Attribute: "mx_RNR_Response", Value: "Asked for a call now" }]);
    expect(sent[0].url).toContain("Lead.Update");
    expect(sent[0].url).toContain("leadId=L1");
  });

  it("REFUSES a blank attribute instead of sending it", async () => {
    // A blank attribute would be accepted with HTTP 200 and change nothing,
    // so it must never leave here.
    const setLeadField = await load();
    expect(await setLeadField("L1", "", "x")).toBe(false);
    expect(await setLeadField("L1", "   ", "x")).toBe(false);
    expect(sent).toHaveLength(0);
  });

  it("refuses a blank lead id", async () => {
    const setLeadField = await load();
    expect(await setLeadField("", "mx_X", "v")).toBe(false);
    expect(sent).toHaveLength(0);
  });

  it("trims the attribute, so a stray space in config still works", async () => {
    const setLeadField = await load();
    await setLeadField("L1", "  mx_RNR_Response  ", "v");
    expect((sent[0].body as { Attribute: string }[])[0].Attribute).toBe("mx_RNR_Response");
  });

  it("sends an empty string rather than the word undefined", async () => {
    const setLeadField = await load();
    await setLeadField("L1", "mx_X", undefined as unknown as string);
    expect((sent[0].body as { Value: string }[])[0].Value).toBe("");
  });

  it("reports false when the provider refuses", async () => {
    httpOk = false;
    const setLeadField = await load();
    expect(await setLeadField("L1", "mx_X", "v")).toBe(false);
  });

  it("is off when LeadSquared is not configured", async () => {
    delete process.env.LSQ_ACCESS_KEY;
    vi.resetModules();
    const setLeadField = await load();
    expect(await setLeadField("L1", "mx_X", "v")).toBe(false);
    expect(sent).toHaveLength(0);
  });
});

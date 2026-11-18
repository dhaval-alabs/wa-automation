// The second set of ad-platform routes: Meta for leads who clicked an ad to a
// website (fbclid), Google Ads through Google's Data Manager API (gclid), and
// the click ids reaching the contact from LeadSquared. Shapes follow Meta's
// customer-information rules and Google's Data Manager send-events guide.
// Every id, token and number is synthetic.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

const meta = await import("../integrations/connectors/metaconversions");
const g = await import("../integrations/connectors/googleadsconversions");
const { utmAttributes } = await import("../attribution");
const { parseLsqWebhook } = await import("../lsqwebhook");
type Ev = Parameters<typeof meta.buildEvent>[0];
const sha = (s: string) => createHash("sha256").update(s).digest("hex");

const web: Ev = { key: "lead.stage_changed", channelId: null, platform: "whatsapp", phone: "919876500001", name: "Asha", email: " Asha.V@Example.com ", stage: "Qualified", ids: { fbclid: "IwAR-synthetic", fbclidAt: 1_699_000_000_000 }, dedupeKey: "919876500001:qualified" };
const gl: Ev = { ...web, ids: { gclid: "Cj0-synthetic" } };
const NOW = 1_700_000_000;

let calls: { url: string; method: string; headers: Record<string, string>; body: string }[] = [];
function serve(routes: { match: RegExp; status?: number; json: unknown }[]) {
  vi.stubGlobal("fetch", async (url: string, init: RequestInit = {}) => {
    calls.push({ url, method: init.method ?? "GET", headers: (init.headers ?? {}) as Record<string, string>, body: String(init.body ?? "") });
    const r = routes.find(x => x.match.test(url));
    if (!r) throw new TypeError(`fetch failed: ${url}`);
    return new Response(JSON.stringify(r.json), { status: r.status ?? 200 });
  });
}
beforeEach(() => { calls = []; });
afterEach(() => { vi.unstubAllGlobals(); });

describe("Meta, website clicks", () => {
  it("hashes email and phone the way Meta normalises them", () => {
    expect(meta.hashedEmail(" Asha.V@Example.com ")).toBe(sha("asha.v@example.com"));
    expect(meta.hashedPhone("+91 98765-00001")).toBe(sha("919876500001"));
    expect(meta.hashedEmail("not an email")).toBeNull();
    expect(meta.hashedPhone("12345")).toBeNull();
  });
  it("builds fbc from the first-seen time in ms, never in the future", () => {
    expect(meta.fbcFor("IwAR-x", 1_699_000_000_000, 1_700_000_000_000)).toBe("fb.1.1699000000000.IwAR-x");
    expect(meta.fbcFor("IwAR-x", undefined, 1_700_000_000_000)).toBe("fb.1.1700000000000.IwAR-x");
    expect(meta.fbcFor("IwAR-x", 9_999_999_999_999, 1_700_000_000_000)).toBe("fb.1.1700000000000.IwAR-x");
  });
  it("a website lead goes the CRM way with hashed email, phone and fbc; nothing in clear", () => {
    const b = meta.buildEvent(web, { stageMap: "Qualified = qualified_lead" }, NOW) as { route: string; event: Record<string, unknown> };
    expect(b.route).toBe("web");
    expect(b.event).toEqual({
      event_name: "qualified_lead", event_time: NOW, action_source: "system_generated",
      user_data: { em: [sha("asha.v@example.com")], ph: [sha("919876500001")], fbc: "fb.1.1699000000000.IwAR-synthetic" },
      custom_data: { event_source: "crm", lead_event_source: "Mindbird" },
    });
    expect(JSON.stringify(b.event)).not.toMatch(/asha|919876500001/i);
  });
  it("a click id outranks a website click when both are on file", () => {
    expect(meta.routeFor({ ctwaClid: "c", fbclid: "f" })).toBe("whatsapp");
    expect(meta.routeFor({ metaLeadId: "1", fbclid: "f" })).toBe("crm");
    expect(meta.routeFor({ gclid: "g" })).toBeNull();
  });
  it("is skipped when a website lead has neither email nor phone to match on", () => {
    expect(meta.buildEvent({ ...web, phone: "", email: undefined }, { stageMap: "Qualified = q" }, NOW)).toMatchObject({ skip: expect.stringMatching(/needs an email or phone/) });
  });
  it("finds the dataset from the WhatsApp Business Account when no ID is given, and saves it", async () => {
    serve([{ match: /\/5555666677778888\/dataset/, json: { id: "9999888877776666" } }, { match: /\/9999888877776666\?fields/, json: { id: "9999888877776666" } }]);
    const r = await meta.metaConversionsProvider.connect({ config: { wabaId: "5555666677778888", stageMap: "" }, secrets: { token: "t", accessToken: "EAAB-x" } });
    expect(r).toMatchObject({ ok: true, config: { datasetId: "9999888877776666" } });
    expect(calls[0]).toMatchObject({ method: "POST" });
    expect(r.detail).toMatch(/found your WhatsApp account's dataset/);
  });
});

describe("Google Ads through the Data Manager API", () => {
  const CFG = { customerId: "123-456-7890", stageMap: "Qualified = 111, Enrolled = 222", clientId: "cid.apps.googleusercontent.com", conversionValue: "20000", currency: "inr", adUserDataConsent: "granted" };
  const SECRETS = { token: "inbound", clientSecret: "sec-x", refreshToken: "rt-x" };

  it("hashes the way Google normalises: E.164 phones, gmail dots removed", () => {
    expect(g.googlePhoneHash("919876500001")).toBe(sha("+919876500001"));
    expect(g.googleEmailHash(" A.Sha.V@Gmail.com")).toBe(sha("ashav@gmail.com"));
    expect(g.googleEmailHash("a.sha@example.com")).toBe(sha("a.sha@example.com"));
  });
  it("builds the events:ingest request: destination, gclid, hashed identifiers, consent, no clear PII", () => {
    const b = g.buildGoogleRequest(gl, CFG, new Date("2026-11-18T10:00:00Z")) as { body: Record<string, unknown>; actionId: string };
    expect(b.actionId).toBe("111");
    expect(b.body.destinations).toEqual([{ operatingAccount: { accountType: "GOOGLE_ADS", accountId: "1234567890" }, loginAccount: { accountType: "GOOGLE_ADS", accountId: "1234567890" }, productDestinationId: "111" }]);
    expect(b.body.encoding).toBe("HEX");
    expect(b.body.consent).toEqual({ adUserData: "CONSENT_GRANTED" });
    const ev = (b.body.events as Record<string, unknown>[])[0];
    expect(ev).toMatchObject({ eventTimestamp: "2026-11-18T10:00:00.000Z", eventSource: "OTHER", adIdentifiers: { gclid: "Cj0-synthetic" }, conversionValue: 20000, currency: "INR" });
    expect(ev.userData).toEqual({ userIdentifiers: [{ emailAddress: sha("asha.v@example.com") }, { phoneNumber: sha("+919876500001") }] });
    expect(String(ev.transactionId)).toHaveLength(32);
    expect(JSON.stringify(b.body)).not.toMatch(/asha|919876500001/i);
  });
  it("uses the manager account as the login account when one is given", () => {
    const b = g.buildGoogleRequest(gl, { ...CFG, loginCustomerId: "098-765-4321" }) as unknown as { body: { destinations: { loginAccount: { accountId: string } }[] } };
    expect(b.body.destinations[0].loginAccount.accountId).toBe("0987654321");
  });
  it("is skipped for a lead from no Google ad, an unmapped stage, or a non-stage event", () => {
    expect(g.buildGoogleRequest({ ...gl, ids: { fbclid: "f" } }, CFG)).toMatchObject({ skip: expect.stringMatching(/no gclid/) });
    expect(g.buildGoogleRequest({ ...gl, stage: "Contacted" }, CFG)).toMatchObject({ skip: expect.stringMatching(/not in your stage map/) });
    expect(g.buildGoogleRequest({ ...gl, key: "lead.created" }, CFG)).toMatchObject({ skip: expect.stringMatching(/Only stage changes/) });
  });
  it("leaves consent out unless the business stated it, and sets validateOnly in test mode", () => {
    const plain = g.buildGoogleRequest(gl, { ...CFG, adUserDataConsent: "" }) as { body: Record<string, unknown> };
    expect(plain.body.consent).toBeUndefined();
    expect(plain.body.validateOnly).toBeUndefined();
    const test = g.buildGoogleRequest(gl, { ...CFG, validateOnly: "yes" }) as { body: Record<string, unknown> };
    expect(test.body.validateOnly).toBe(true);
  });
  it("swaps the refresh token for an access token, then posts with a Bearer header", async () => {
    serve([{ match: /oauth2\.googleapis\.com\/token/, json: { access_token: "ya29-synthetic" } }, { match: /datamanager\.googleapis\.com\/v1\/events:ingest/, json: { requestId: "r1" } }]);
    const out = await g.googleAdsConversionsProvider.send({ event: gl, config: CFG, secrets: SECRETS, portalUrl: null });
    expect(out).toEqual({ sent: true, detail: "Recorded a conversion in Google Ads (action 111)." });
    expect(calls.map(c => c.method)).toEqual(["POST", "POST"]);
    expect(calls[0].body).toContain("grant_type=refresh_token");
    expect(calls[1].headers.Authorization).toBe("Bearer ya29-synthetic");
    expect(calls[1].body).not.toContain("rt-x");
  });
  it("explains a refused token or account, and retries only a 5xx or rate limit", async () => {
    serve([{ match: /token/, status: 400, json: { error: "invalid_grant" } }]);
    await expect(g.googleAdsConversionsProvider.send({ event: gl, config: CFG, secrets: SECRETS, portalUrl: null })).rejects.toThrow(/refresh token/);
    serve([{ match: /token/, json: { access_token: "a" } }, { match: /ingest/, status: 403, json: { error: { message: "denied" } } }]);
    expect(await g.googleAdsConversionsProvider.send({ event: gl, config: CFG, secrets: SECRETS, portalUrl: null }).catch(e => e)).toMatchObject({ retry: false, message: expect.stringMatching(/cannot upload to that Google Ads account/) });
    serve([{ match: /token/, json: { access_token: "a" } }, { match: /ingest/, status: 503, json: {} }]);
    expect(await g.googleAdsConversionsProvider.send({ event: gl, config: CFG, secrets: SECRETS, portalUrl: null }).catch(e => e)).toMatchObject({ retry: true });
  });
  it("checks the account ID, the stage map and the OAuth credentials before connecting", async () => {
    serve([{ match: /token/, json: { access_token: "a" } }]);
    expect(await g.googleAdsConversionsProvider.connect({ config: CFG, secrets: SECRETS })).toMatchObject({ ok: true });
    expect(await g.googleAdsConversionsProvider.connect({ config: { ...CFG, customerId: "12345" }, secrets: SECRETS })).toMatchObject({ ok: false });
    expect(await g.googleAdsConversionsProvider.connect({ config: { ...CFG, stageMap: "Qualified = Purchase" }, secrets: SECRETS })).toMatchObject({ ok: false, detail: expect.stringMatching(/conversion action ID/) });
    expect(await g.googleAdsConversionsProvider.connect({ config: CFG, secrets: { token: "x", clientSecret: "", refreshToken: "" } })).toMatchObject({ ok: false });
  });
});

describe("click ids reach the contact", () => {
  it("a gclid from a tracked link is stamped on the contact, beside the fbclid", () => {
    expect(utmAttributes({ gclid: "Cj0-x", fbclid: "IwAR-x" })).toMatchObject({ gclid: "Cj0-x", fbclid: "IwAR-x" });
  });
  it("LeadSquared's mx_FBCLID and mx_gclid are read from the webhook", () => {
    const ev = parseLsqWebhook({ Phone: "9876500001", mx_FBCLID: "IwAR-x", mx_gclid: "Cj0-x" });
    expect(ev).toMatchObject({ fbclid: "IwAR-x", gclid: "Cj0-x" });
  });
  it("the first click wins: LeadSquared fills a click id only when the contact has none", () => {
    const src = readFileSync(`${process.cwd()}/src/lib/lsqapply.ts`, "utf8");
    expect(src).toContain("if (ev.fbclid && !existing?.attributes?.fbclid)");
    expect(src).toContain("if (ev.gclid && !existing?.attributes?.gclid)");
  });
  it("both connectors are registered and in the catalogue with secrets kept secret", () => {
    const out = readFileSync(`${process.cwd()}/src/lib/integrations/outbound.ts`, "utf8");
    expect(out).toContain("google_ads_conversions: googleAdsConversionsProvider");
    const cat = readFileSync(`${process.cwd()}/src/lib/integrations/catalog.ts`, "utf8");
    const entry = cat.slice(cat.indexOf('id: "google_ads_conversions"'));
    expect(entry).toMatch(/key: "clientSecret", label: "OAuth client secret", secret: true/);
    expect(entry).toMatch(/key: "refreshToken", label: "Refresh token", secret: true/);
  });
});

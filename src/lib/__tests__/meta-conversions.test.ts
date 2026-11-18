// Telling Meta what happened to a lead after the ad click.
//
// Request shapes are checked against Meta's Conversions API guides (Business
// Messaging for Click-to-WhatsApp, CRM / Conversion Leads for lead forms), and
// the rules that protect the business are pinned: a lead that did not come from
// a Meta ad is never sent, each (lead, stage) goes once, and the access token
// never appears in anything shown back. Ids, tokens and numbers are synthetic.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { readFileSync } from "node:fs";

const h = vi.hoisted(() => ({
  connections: [] as { row: Record<string, unknown>; secrets: Record<string, string> }[],
  claimResult: "log-1" as string | null,
  claimed: [] as { externalId: string | null; eventKey: string }[],
  settled: [] as [string, string, string][],
  contact: null as null | { phone: string; name: string; channelId: string | null; attributes: Record<string, string> },
  announced: [] as unknown[],
}));

vi.mock("../integrations/store", () => ({
  connectedWithSecrets: async () => h.connections,
  claimEvent: async (_i: unknown, e: { externalId: string | null; eventKey: string }) => { h.claimed.push(e); return h.claimResult; },
  settleEvent: async (id: string, outcome: string, detail: string) => { h.settled.push([id, outcome, detail]); },
  noteActivity: async () => undefined,
}));
vi.mock("../supabase", () => ({ serviceDb: () => ({ from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: null, error: null }) }) }) }) }) }));
vi.mock("../links", () => ({ siteUrl: () => "https://portal.example", siteUrlUsable: () => true }));
vi.mock("../store", () => ({ getContactByPhoneLoose: async () => h.contact }));

const meta = await import("../integrations/connectors/metaconversions");
const { dispatchOutbound, subscribedTo } = await import("../integrations/outbound");
const delivery = await import("../integrations/delivery");
type BuiltEvent = import("../integrations/connectors/metaconversions").BuiltEvent;
type Ev = Parameters<typeof dispatchOutbound>[0];

const CONFIG = { datasetId: "1111222233334444", wabaId: "5555666677778888", stageMap: "Qualified = QualifiedLead, Enrolled = Purchase, New lead = LeadSubmitted", purchaseValue: "20000", currency: "inr" };
const TOKEN = "EAAB-synthetic-token-123";
const wa: Ev = { key: "lead.stage_changed", channelId: null, platform: "whatsapp", phone: "919876500001", name: "Asha", stage: "Qualified", ids: { ctwaClid: "ARAkLkA-synthetic-click" }, dedupeKey: "919876500001:qualified" };
const form: Ev = { key: "lead.stage_changed", channelId: null, platform: "whatsapp", phone: "919876500002", name: "Ravi", stage: "Qualified", ids: { metaLeadId: "123456789012345" }, dedupeKey: "919876500002:qualified" };
const NOW = 1_700_000_000;

let calls: { url: string; method: string; body: unknown }[] = [];
function serve(status = 200, json: unknown = { events_received: 1, messages: [], fbtrace_id: "x" }) {
  vi.stubGlobal("fetch", async (url: string, init: RequestInit = {}) => {
    calls.push({ url, method: init.method ?? "GET", body: init.body ? JSON.parse(String(init.body)) : null });
    return new Response(JSON.stringify(json), { status });
  });
}
beforeEach(() => { calls = []; h.connections = []; h.claimResult = "log-1"; h.claimed = []; h.settled = []; h.contact = null; h.announced = []; });
afterEach(() => { vi.unstubAllGlobals(); });

describe("the stage map", () => {
  it("reads 'Stage = Event' pairs split by comma, semicolon or new line, and ignores the rest", () => {
    const m = meta.parseStageMap("Qualified = QualifiedLead, Enrolled=Purchase;\nNew lead = LeadSubmitted\nno equals here\n= nothing");
    expect([...m.entries()]).toEqual([["qualified", "QualifiedLead"], ["enrolled", "Purchase"], ["new lead", "LeadSubmitted"]]);
    expect(meta.parseStageMap(undefined).size).toBe(0);
  });
  it("knows Meta's names for WhatsApp ads, in Meta's spelling", () => {
    expect(meta.waEventName("qualifiedlead")).toBe("QualifiedLead");
    expect(meta.waEventName(" Purchase ")).toBe("Purchase");
    expect(meta.waEventName("Lead")).toBeNull();            // a pixel event Meta rejects here
    expect(meta.waEventName("Qualified")).toBeNull();
  });
});

describe("which of Meta's routes a lead can use", () => {
  it("a click id means WhatsApp ads, a lead id means a lead form, neither means no ad", () => {
    expect(meta.routeFor({ ctwaClid: "c" })).toBe("whatsapp");
    expect(meta.routeFor({ metaLeadId: "1" })).toBe("crm");
    expect(meta.routeFor({ ctwaClid: "c", metaLeadId: "1" })).toBe("whatsapp");
    expect(meta.routeFor({})).toBeNull();
    expect(meta.routeFor(undefined)).toBeNull();
  });
});

describe("the event built for Meta", () => {
  it("Click-to-WhatsApp: the documented shape, the click id unhashed, no PII", () => {
    const b = meta.buildEvent(wa, CONFIG, NOW) as BuiltEvent;
    expect(b.route).toBe("whatsapp");
    expect(b.event).toEqual({
      event_name: "QualifiedLead", event_time: NOW, action_source: "business_messaging", messaging_channel: "whatsapp",
      user_data: { whatsapp_business_account_id: "5555666677778888", ctwa_clid: "ARAkLkA-synthetic-click" },
    });
    expect(JSON.stringify(b.event)).not.toMatch(/919876500001|Asha/);
  });
  it("a Purchase carries currency and value; other events do not", () => {
    const p = meta.buildEvent({ ...wa, stage: "Enrolled" }, CONFIG, NOW) as BuiltEvent;
    expect(p.event.custom_data).toEqual({ currency: "INR", value: 20000 });
    expect(p.event.event_name).toBe("Purchase");
    expect((meta.buildEvent(wa, CONFIG, NOW) as BuiltEvent).event.custom_data).toBeUndefined();
    const own = meta.buildEvent({ ...wa, stage: "Enrolled", valueAmount: 45000, currency: "aed" }, CONFIG, NOW) as BuiltEvent;
    expect(own.event.custom_data).toEqual({ currency: "AED", value: 45000 });
  });
  it("lead form: the stage label is the event, lead_id is the identity, source is crm", () => {
    const b = meta.buildEvent(form, { ...CONFIG, leadSource: "AnalytixLabs CRM" }, NOW) as BuiltEvent;
    expect(b.route).toBe("crm");
    expect(b.event).toEqual({
      event_name: "QualifiedLead", event_time: NOW, action_source: "system_generated",
      user_data: { lead_id: "123456789012345" }, custom_data: { event_source: "crm", lead_event_source: "AnalytixLabs CRM" },
    });
  });
  it("a lead form's first event is the raw 'Lead' even with no mapping for it", () => {
    const b = meta.buildEvent({ ...form, key: "lead.created", stage: undefined }, { ...CONFIG, stageMap: "Qualified = QualifiedLead" }, NOW) as BuiltEvent;
    expect(b.event.event_name).toBe("Lead");
  });
  it("is skipped, with the reason, for a lead from no ad, an unmapped stage, or a name Meta rejects for WhatsApp", () => {
    expect(meta.buildEvent({ ...wa, ids: undefined }, CONFIG, NOW)).toMatchObject({ skip: expect.stringMatching(/did not come from a Meta ad/) });
    expect(meta.buildEvent({ ...wa, stage: "Contacted" }, CONFIG, NOW)).toMatchObject({ skip: expect.stringMatching(/"Contacted" is not in your stage map/) });
    expect(meta.buildEvent(wa, { ...CONFIG, stageMap: "Qualified = Lead" }, NOW)).toMatchObject({ skip: expect.stringMatching(/not an event name Meta accepts for WhatsApp ads/) });
    // the same label is fine for a lead form
    expect(meta.buildEvent(form, { ...CONFIG, stageMap: "Qualified = Lead" }, NOW)).toMatchObject({ route: "crm" });
  });
});

describe("sending", () => {
  const ctx = (event: Ev, config = CONFIG) => ({ event, config, secrets: { token: "inbound", accessToken: TOKEN }, portalUrl: null });

  it("POSTs to the dataset's events endpoint with the token in the query, never the body", async () => {
    serve();
    const out = await meta.metaConversionsProvider.send(ctx(wa));
    expect(out).toEqual({ sent: true, detail: "Sent QualifiedLead to Meta (Click-to-WhatsApp)." });
    expect(calls).toHaveLength(1);
    expect(calls[0].method).toBe("POST");
    expect(calls[0].url).toMatch(/^https:\/\/graph\.facebook\.com\/v[\d.]+\/1111222233334444\/events\?access_token=/);
    expect(calls[0].url).toContain(TOKEN);
    expect(JSON.stringify(calls[0].body)).not.toContain(TOKEN);
    expect((calls[0].body as { partner_agent: string }).partner_agent).toBe("mindbird");
    expect((calls[0].body as { data: unknown[] }).data).toHaveLength(1);
  });
  it("uses the saved access token, not the connection's inbound webhook token", async () => {
    serve();
    await meta.metaConversionsProvider.send({ ...ctx(wa), secrets: { token: "INBOUND-WEBHOOK", accessToken: TOKEN } });
    expect(calls[0].url).toContain(encodeURIComponent(TOKEN));
    expect(calls[0].url).not.toContain("INBOUND-WEBHOOK");
  });
  it("sends nothing, and says why, when the lead is not from a Meta ad", async () => {
    serve();
    const out = await meta.metaConversionsProvider.send(ctx({ ...wa, ids: undefined }));
    expect(out.sent).toBe(false);
    expect(calls).toHaveLength(0);
  });
  it("needs the WhatsApp Business Account ID for WhatsApp ads, but not for lead forms", async () => {
    serve();
    await expect(meta.metaConversionsProvider.send(ctx(wa, { ...CONFIG, wabaId: "" }))).rejects.toThrow(/WhatsApp Business Account ID/);
    const ok = await meta.metaConversionsProvider.send(ctx(form, { ...CONFIG, wabaId: "" }));
    expect(ok.sent).toBe(true);
  });
  it("turns Meta's refusals into plain words and never repeats the token", async () => {
    for (const [status, body, re] of [
      [401, { error: { message: `Invalid OAuth access token ${TOKEN}` } }, /did not accept the access token/],
      [403, { error: { message: "Permission denied" } }, /does not have permission on this dataset/],
      [400, { error: { message: "Unsupported get request. Object does not exist" } }, /cannot find that dataset/],
    ] as [number, unknown, RegExp][]) {
      serve(status, body);
      const err = await meta.metaConversionsProvider.send(ctx(wa)).catch(e => e) as Error;
      expect(err.message).toMatch(re);
      expect(err.message).not.toContain(TOKEN);
    }
  });
  it("retries only what could pass: a 5xx or a rate limit, not a refusal of the event", async () => {
    serve(500, { error: { message: "boom" } });
    expect(await meta.metaConversionsProvider.send(ctx(wa)).catch(e => e)).toMatchObject({ retry: true });
    serve(429, {});
    expect(await meta.metaConversionsProvider.send(ctx(wa)).catch(e => e)).toMatchObject({ retry: true });
    serve(400, { error: { message: "Invalid parameter" } });
    expect(await meta.metaConversionsProvider.send(ctx(wa)).catch(e => e)).toMatchObject({ retry: false });
  });
  it("is an error, not a success, when Meta received no event", async () => {
    serve(200, { events_received: 0 });
    await expect(meta.metaConversionsProvider.send(ctx(wa))).rejects.toThrow(/received no event/);
  });
});

describe("connecting", () => {
  it("checks the dataset with a read before saving, and explains what is wrong", async () => {
    serve(200, { id: "1111222233334444", name: "Dataset" });
    const ok = await meta.metaConversionsProvider.connect({ config: CONFIG, secrets: { token: "t", accessToken: TOKEN } });
    expect(ok.ok).toBe(true);
    expect(calls[0].method).toBe("GET");
    expect(calls[0].url).toMatch(/\/1111222233334444\?fields=id,name&access_token=/);
    expect(ok.detail).not.toContain(TOKEN);
    expect(await meta.metaConversionsProvider.connect({ config: { ...CONFIG, datasetId: "abc" }, secrets: { token: "t", accessToken: TOKEN } })).toMatchObject({ ok: false });
    expect(await meta.metaConversionsProvider.connect({ config: CONFIG, secrets: { token: "t", accessToken: "" } })).toMatchObject({ ok: false, detail: expect.stringMatching(/access token/) });
    serve(403, { error: { message: "no permission" } });
    expect(await meta.metaConversionsProvider.connect({ config: CONFIG, secrets: { token: "t", accessToken: TOKEN } })).toMatchObject({ ok: false });
  });
  it("warns that names Meta rejects for WhatsApp ads work for lead forms only", async () => {
    serve(200, {});
    const r = await meta.metaConversionsProvider.connect({ config: { ...CONFIG, stageMap: "Qualified = Qualified" }, secrets: { token: "t", accessToken: TOKEN } });
    expect(r.ok).toBe(true);
    expect(r.detail).toMatch(/lead forms only: Qualified/);
  });
});

describe("each (lead, stage) is sent once", () => {
  const row = { id: "i1", tenantId: "t1", kind: "meta_conversions", status: "connected", config: CONFIG };
  it("a repeat with the same key is dropped without calling Meta", async () => {
    serve();
    h.connections = [{ row, secrets: { token: "x", accessToken: TOKEN } }];
    h.claimResult = null;       // already delivered
    const out = await dispatchOutbound(wa, "t1");
    expect(out).toEqual([{ kind: "meta_conversions", outcome: "ignored", detail: "Already sent to this connection." }]);
    expect(calls).toHaveLength(0);
    expect(h.claimed[0].externalId).toBe("919876500001:qualified");
  });
  it("the first send goes out and is logged against its key", async () => {
    serve();
    h.connections = [{ row, secrets: { token: "x", accessToken: TOKEN } }];
    const out = await dispatchOutbound(wa, "t1");
    expect(out[0].outcome).toBe("processed");
    expect(calls).toHaveLength(1);
    expect(h.settled[0][1]).toBe("processed");
  });
  it("only a connection that ticked the stage event is sent it", () => {
    expect(subscribedTo({ kind: "meta_conversions", config: { events: "lead.stage_changed" } }, "lead.stage_changed")).toBe(true);
    expect(subscribedTo({ kind: "meta_conversions", config: { events: "lead.created" } }, "lead.stage_changed")).toBe(false);
    // Slack was never offered stage changes, whatever it ticked
    expect(subscribedTo({ kind: "slack", config: {} }, "lead.stage_changed")).toBe(false);
  });
});

describe("announcing a stage", () => {
  beforeEach(() => { delivery.setAnnouncer(e => { h.announced.push(e); }); });
  afterEach(() => { delivery.setAnnouncer(undefined); });

  it("speaks for a lead that came from a WhatsApp ad, with its click id and a once-only key", async () => {
    h.contact = { phone: "919876500001", name: "Asha", channelId: "ch1", attributes: { ctwa_clid: "ARAkLkA-synthetic-click" } };
    const { announceStage } = await import("../conversions");
    await announceStage("9876500001", "Qualified");
    expect(h.announced).toEqual([expect.objectContaining({
      key: "lead.stage_changed", channelId: "ch1", stage: "Qualified", phone: "919876500001",
      ids: { ctwaClid: "ARAkLkA-synthetic-click" }, dedupeKey: "919876500001:qualified",
    })]);
  });
  it("speaks for a lead-form lead with its Meta lead id", async () => {
    h.contact = { phone: "919876500002", name: "Ravi", channelId: null, attributes: { meta_lead_id: "123456789012345" } };
    const { announceStage } = await import("../conversions");
    await announceStage("919876500002", " Enrolled ");
    expect(h.announced[0]).toMatchObject({ stage: "Enrolled", ids: { metaLeadId: "123456789012345" }, dedupeKey: "919876500002:enrolled" });
  });
  it("is silent for a lead from no Meta ad, an unknown contact, or an empty stage", async () => {
    const { announceStage } = await import("../conversions");
    h.contact = { phone: "919876500003", name: "Organic", channelId: null, attributes: { ad_id: "123" } };
    await announceStage("919876500003", "Qualified");
    h.contact = null;
    await announceStage("919876500004", "Qualified");
    h.contact = { phone: "919876500001", name: "A", channelId: null, attributes: { ctwa_clid: "c" } };
    await announceStage("919876500001", "  ");
    expect(h.announced).toEqual([]);
  });
});

describe("wired in", () => {
  const read = (p: string) => readFileSync(`${process.cwd()}/src/${p}`, "utf8");
  it("the pipeline and the LeadSquared sync announce a stage; the LeadSquared one only when it changed", () => {
    expect(read("lib/pipeline.ts")).toContain("announceStage(phone, stage.name)");
    expect(read("lib/lsqapply.ts")).toContain("if (ev.stage && ev.stage !== prevStage) await announceStage(canonical, ev.stage);");
  });
  it("a lead form's Meta lead id is kept on the contact and goes with the new-lead event, once", () => {
    const m = read("app/api/webhooks/messenger/route.ts");
    expect(m).toContain("attributes.meta_lead_id = leadgenId;");
    expect(m).toContain("ids: { metaLeadId: leadgenId }, dedupeKey: `lead:${leadgenId}`");
  });
  it("the connector is registered, in the catalogue, with the token stored as a secret", () => {
    expect(read("lib/integrations/outbound.ts")).toContain("meta_conversions: metaConversionsProvider");
    const cat = read("lib/integrations/catalog.ts");
    const entry = cat.slice(cat.indexOf('id: "meta_conversions"'));
    expect(entry).toMatch(/key: "accessToken", label: "Access token", secret: true/);
    expect(entry).toContain('sends: ["lead.stage_changed", "lead.created"]');
  });
});

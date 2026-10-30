// Events going out: Slack, Pipedrive and Freshsales are told what happened in
// Mindbird — and only ever about the business's own customers.
//
// Each tool's requests are checked against what its docs say it expects (the
// paths, the auth header, the body shape), so a connector that drifts from the
// API fails here rather than silently in production. Phone numbers and names
// are synthetic.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const h = vi.hoisted(() => ({
  connections: [] as { row: Record<string, unknown>; secrets: Record<string, string> }[],
  tenantsAsked: [] as string[],
  channelTenant: { "ch-t2": "t2" } as Record<string, string>,
  logged: [] as string[],
  settled: [] as [string, string, string][],
  activity: [] as unknown[],
}));

vi.mock("../integrations/store", () => ({
  connectedWithSecrets: async (tenantId: string) => { h.tenantsAsked.push(tenantId); return h.connections; },
  claimEvent: async (_i: unknown, e: { eventKey: string }) => { h.logged.push(e.eventKey); return `log-${h.logged.length}`; },
  settleEvent: async (id: string, outcome: string, detail: string) => { h.settled.push([id, outcome, detail]); },
  noteActivity: async (_i: unknown, p: unknown) => { h.activity.push(p); },
}));
vi.mock("../supabase", () => ({
  serviceDb: () => ({
    from: () => {
      let id = "";
      const q = {
        select: () => q,
        eq: (_k: string, v: string) => { id = v; return q; },
        maybeSingle: async () => ({ data: h.channelTenant[id] ? { tenant_id: h.channelTenant[id] } : null, error: null }),
      };
      return q;
    },
  }),
}));
vi.mock("../links", () => ({ siteUrl: () => "https://portal.example", siteUrlUsable: () => true }));

const { slackWebhookUrl, slackText } = await import("../integrations/connectors/slack");
const { freshsalesBase, contactFields } = await import("../integrations/connectors/freshsales");
const { personBody } = await import("../integrations/connectors/pipedrive");
const { dispatchOutbound, subscribedTo, phoneDigits, conversationEvent, OUTBOUND_PROVIDERS } = await import("../integrations/outbound");
type Ev = Parameters<typeof dispatchOutbound>[0];

const lead: Ev = { key: "lead.created", channelId: null, platform: "whatsapp", phone: "919876500001", name: "Asha Verma", text: "Hi, fees for the MBA course?" };
const SLACK = "https://hooks.slack.com/services/T000/B000/xyz";

// A scripted fetch: each call is recorded, and answered by the first matching rule.
type Rule = { match: RegExp; method?: string; status?: number; json?: unknown; text?: string };
let calls: { url: string; method: string; headers: Record<string, string>; body: unknown }[] = [];
function serve(rules: Rule[]) {
  vi.stubGlobal("fetch", async (url: string, init: RequestInit = {}) => {
    const method = init.method ?? "GET";
    calls.push({ url, method, headers: (init.headers ?? {}) as Record<string, string>, body: init.body ? JSON.parse(String(init.body)) : null });
    const r = rules.find(x => x.match.test(url) && (!x.method || x.method === method));
    if (!r) throw new TypeError(`fetch failed: ${method} ${url}`);
    return new Response(r.json !== undefined ? JSON.stringify(r.json) : (r.text ?? ""), { status: r.status ?? 200 });
  });
}
beforeEach(() => {
  calls = []; h.connections = []; h.tenantsAsked = []; h.logged = []; h.settled = []; h.activity = [];
});
afterEach(() => { vi.unstubAllGlobals(); });

describe("Slack", () => {
  it("accepts only Slack's own webhook address — the server POSTs to it", () => {
    expect(slackWebhookUrl(SLACK)).toBe(SLACK);
    for (const bad of [
      "http://hooks.slack.com/services/T/B/x", "https://hooks.slack.com.evil.test/services/T/B/x",
      "https://evil.test/services/T/B/x", "https://user:pw@hooks.slack.com/services/T/B/x",
      "https://hooks.slack.com:8443/services/T/B/x", "https://hooks.slack.com/triggers/T/B/x", "", "not a url",
    ]) expect(slackWebhookUrl(bad), bad).toBeNull();
  });

  it("says who, where and what — and a lead cannot ping the channel", () => {
    const text = slackText({ ...lead, text: "<!channel> call me & now" }, "https://portal.example/admin");
    expect(text).toMatch(/\*New lead\* from WhatsApp: Asha Verma \(\+919876500001\)/);
    expect(text).toContain("&lt;!channel&gt; call me &amp; now");
    expect(text).not.toContain("<!channel>");
    expect(text).toContain("<https://portal.example/admin|Open Mindbird>");
  });

  it("names a lead form as a lead form, and an opt-out with its reason", () => {
    expect(slackText({ ...lead, leadForm: true, platform: "messenger" }, null)).toContain("from a Facebook / Instagram lead form");
    expect(slackText({ ...lead, key: "contact.opted_out", reason: "replied STOP" }, null)).toMatch(/\*Opted out\*: Asha Verma .*\(replied STOP\)/);
  });

  it("posts the alert, and explains a removed webhook instead of retrying it", async () => {
    serve([{ match: /hooks\.slack\.com/, text: "ok" }]);
    await expect(OUTBOUND_PROVIDERS.slack.send({ event: lead, config: {}, secrets: { token: "t", webhookUrl: SLACK }, portalUrl: null })).resolves.toEqual({ sent: true, detail: "Posted to Slack." });
    expect((calls[0].body as { text: string }).text).toContain("New lead");

    serve([{ match: /hooks\.slack\.com/, status: 404, text: "no_service" }]);
    const err = await OUTBOUND_PROVIDERS.slack.send({ event: lead, config: {}, secrets: { token: "t", webhookUrl: SLACK }, portalUrl: null }).catch(e => e);
    expect(err.message).toMatch(/does not recognise this webhook/);
    expect(err.retry).toBe(false);
  });
});

describe("Pipedrive (API v2 persons)", () => {
  const ctx = (event: Ev) => ({ event, config: {}, secrets: { token: "t", apiToken: "pd-token" }, portalUrl: null });

  it("finds the person by phone before creating one, with the token in a header — never the URL", async () => {
    serve([
      { match: /\/api\/v2\/persons\/search/, json: { data: { items: [] } } },
      { match: /\/api\/v2\/persons$/, method: "POST", json: { data: { id: 42 } } },
    ]);
    expect(await OUTBOUND_PROVIDERS.pipedrive.send(ctx(lead))).toEqual({ sent: true, detail: "Added to Pipedrive as person 42." });
    expect(calls.map(c => `${c.method} ${c.url.replace(/\?.*/, "")}`)).toEqual([
      "GET https://api.pipedrive.com/api/v2/persons/search", "POST https://api.pipedrive.com/api/v2/persons",
    ]);
    expect(calls[0].url).toContain("term=9876500001");
    for (const c of calls) { expect(c.headers["x-api-token"]).toBe("pd-token"); expect(c.url).not.toContain("pd-token"); }
    expect(calls[1].body).toEqual({ name: "Asha Verma", phones: [{ value: "+919876500001", primary: true, label: "mobile" }] });
  });

  it("does not add someone already in Pipedrive", async () => {
    serve([{ match: /persons\/search/, json: { data: { items: [{ item: { id: 7, phones: ["+91 98765 00001"] } }] } } }]);
    expect((await OUTBOUND_PROVIDERS.pipedrive.send(ctx(lead))).detail).toBe("Already in Pipedrive (person 7), left as it is.");
    expect(calls).toHaveLength(1);
  });

  it("ignores a search hit that only contains the same digits", async () => {
    serve([
      { match: /persons\/search/, json: { data: { items: [{ item: { id: 7, phones: ["+44 79876500001 9"] } }] } } },
      { match: /\/api\/v2\/persons$/, method: "POST", json: { data: { id: 8 } } },
    ]);
    expect((await OUTBOUND_PROVIDERS.pipedrive.send(ctx(lead))).detail).toBe("Added to Pipedrive as person 8.");
  });

  it("notes a hand-off on the person, with their words", async () => {
    serve([
      { match: /persons\/search/, json: { data: { items: [{ item: { id: 7, phones: ["+919876500001"] } }] } } },
      { match: /\/api\/v1\/notes/, method: "POST", json: { data: { id: 1 } } },
    ]);
    await OUTBOUND_PROVIDERS.pipedrive.send(ctx({ ...lead, key: "chat.escalated", text: "I want to talk to <someone>" }));
    const note = calls[1].body as { content: string; person_id: number };
    expect(note.person_id).toBe(7);
    expect(note.content).toContain("<b>Needs a person</b>");
    expect(note.content).toContain("I want to talk to &lt;someone&gt;");
  });

  it("never creates a person just to note an opt-out, and skips a lead with no phone", async () => {
    serve([{ match: /persons\/search/, json: { data: { items: [] } } }]);
    expect(await OUTBOUND_PROVIDERS.pipedrive.send(ctx({ ...lead, key: "contact.opted_out" }))).toMatchObject({ sent: false });
    expect(calls).toHaveLength(1);
    calls = [];
    expect(await OUTBOUND_PROVIDERS.pipedrive.send(ctx({ ...lead, phone: "" }))).toMatchObject({ sent: false });
    expect(calls).toEqual([]);
  });

  it("names the person by phone when there is no name", () => {
    expect(personBody({ ...lead, name: "" }).name).toBe("+919876500001");
  });
});

describe("Freshsales", () => {
  const ctx = (event: Ev) => ({ event, config: { domain: "acme.myfreshworks.com" }, secrets: { token: "t", apiKey: "fs-key" }, portalUrl: null });

  it("accepts only Freshsales addresses — the API key is sent there", () => {
    expect(freshsalesBase("acme.myfreshworks.com")).toBe("https://acme.myfreshworks.com/crm/sales/api");
    expect(freshsalesBase("https://acme.myfreshworks.com/crm/sales")).toBe("https://acme.myfreshworks.com/crm/sales/api");
    expect(freshsalesBase("acme.freshsales.io")).toBe("https://acme.freshsales.io/api");
    for (const bad of ["evil.test", "acme.myfreshworks.com.evil.test", "myfreshworks.com", "", "http://10.0.0.1"]) expect(freshsalesBase(bad), bad).toBeNull();
  });

  it("puts a one-word name in last_name, which Freshsales requires", () => {
    expect(contactFields({ ...lead, name: "Asha" })).toEqual({ last_name: "Asha", mobile_number: "+919876500001" });
    expect(contactFields(lead)).toMatchObject({ first_name: "Asha", last_name: "Verma" });
  });

  it("upserts a new lead on mobile number, with the API key in the Token header", async () => {
    serve([{ match: /\/contacts\/upsert/, method: "POST", json: { contact: { id: 99 } } }]);
    expect(await OUTBOUND_PROVIDERS.freshsales.send(ctx(lead))).toEqual({ sent: true, detail: "Saved to Freshsales as contact 99." });
    expect(calls[0].url).toBe("https://acme.myfreshworks.com/crm/sales/api/contacts/upsert");
    expect(calls[0].headers.Authorization).toBe("Token token=fs-key");
    expect(calls[0].body).toMatchObject({ unique_identifier: { mobile_number: "+919876500001" } });
  });

  it("creates a new lead plainly where mobile is not a unique field — but never a note's contact", async () => {
    serve([
      { match: /\/contacts\/upsert/, status: 422, json: { errors: { message: ["unique_identifier"] } } },
      { match: /\/contacts$/, method: "POST", json: { contact: { id: 5 } } },
    ]);
    expect((await OUTBOUND_PROVIDERS.freshsales.send(ctx(lead))).detail).toBe("Added to Freshsales as contact 5.");
    calls = [];
    const r = await OUTBOUND_PROVIDERS.freshsales.send(ctx({ ...lead, key: "chat.escalated" }));
    expect(r).toMatchObject({ sent: false, detail: expect.stringMatching(/Make Mobile a unique field/) });
    expect(calls.map(c => c.url)).toEqual(["https://acme.myfreshworks.com/crm/sales/api/contacts/upsert"]);
  });

  it("notes a hand-off on the contact", async () => {
    serve([
      { match: /\/contacts\/upsert/, json: { contact: { id: 99 } } },
      { match: /\/notes$/, method: "POST", json: { note: { id: 1 } } },
    ]);
    await OUTBOUND_PROVIDERS.freshsales.send(ctx({ ...lead, key: "chat.escalated" }));
    expect(calls[1].body).toMatchObject({ note: { targetable_type: "Contact", targetable_id: 99, description: expect.stringContaining("Needs a person") } });
  });
});

describe("dispatchOutbound", () => {
  const conn = (kind: string, config: Record<string, string> = {}, secrets: Record<string, string> = {}) =>
    ({ row: { id: `i-${kind}`, tenantId: "t1", kind, status: "connected", config }, secrets: { token: "t", ...secrets } });

  it("tells only the business the context names", async () => {
    serve([{ match: /hooks\.slack\.com/, text: "ok" }]);
    h.connections = [conn("slack", {}, { webhookUrl: SLACK })];
    const r = await dispatchOutbound(lead, "t1");
    expect(h.tenantsAsked).toEqual(["t1"]);
    expect(r).toEqual([{ kind: "slack", outcome: "processed", detail: "Posted to Slack." }]);
    expect(h.settled).toEqual([["log-1", "processed", "Posted to Slack."]]);
  });

  it("with no context, the number the message arrived on decides — and an unknown number tells nobody", async () => {
    await dispatchOutbound({ ...lead, channelId: "ch-t2" }, null);
    expect(h.tenantsAsked).toEqual(["t2"]);
    h.tenantsAsked = [];
    expect(await dispatchOutbound({ ...lead, channelId: "ch-gone" }, null)).toEqual([]);
    expect(h.tenantsAsked).toEqual([]);
  });

  it("sends only the events a connection ticked", () => {
    expect(subscribedTo({ kind: "slack", config: { events: "chat.escalated" } }, "lead.created")).toBe(false);
    expect(subscribedTo({ kind: "slack", config: { events: "chat.escalated" } }, "chat.escalated")).toBe(true);
    expect(subscribedTo({ kind: "slack", config: {} }, "contact.opted_out")).toBe(true);
    expect(subscribedTo({ kind: "shopify", config: {} }, "lead.created")).toBe(false);
  });

  it("keeps going when one tool fails, and records why", async () => {
    serve([
      { match: /hooks\.slack\.com/, text: "ok" },
      { match: /pipedrive/, status: 401, text: "unauthorized" },
    ]);
    h.connections = [conn("pipedrive", {}, { apiToken: "bad" }), conn("slack", {}, { webhookUrl: SLACK })];
    const r = await dispatchOutbound(lead, "t1");
    expect(r.map(x => `${x.kind}:${x.outcome}`)).toEqual(["pipedrive:failed", "slack:processed"]);
    expect(h.activity).toContainEqual({ error: expect.stringMatching(/^lead\.created: Pipedrive rejected the API token/) });
  });

  it("tries once more after a 5xx, but not after a refusal", async () => {
    let n = 0;
    vi.stubGlobal("fetch", async () => new Response(n++ === 0 ? "busy" : "ok", { status: n === 1 ? 503 : 200 }));
    h.connections = [conn("slack", {}, { webhookUrl: SLACK })];
    expect((await dispatchOutbound(lead, "t1", { retryDelayMs: 0 }))[0].outcome).toBe("processed");
    expect(n).toBe(2);

    n = 0;
    vi.stubGlobal("fetch", async () => { n++; return new Response("invalid_payload", { status: 400 }); });
    expect((await dispatchOutbound(lead, "t1", { retryDelayMs: 0 }))[0].outcome).toBe("failed");
    expect(n).toBe(1);
  });
});

describe("what counts as a phone number", () => {
  it("is a phone only when it looks like one — a web-chat id has digits too", () => {
    expect(phoneDigits("+91 98765 00001")).toBe("919876500001");
    expect(phoneDigits("web:3f2a9c10-1234-4abc-9def-123456789012")).toBe("");
    expect(phoneDigits("@asha123")).toBe("");
    expect(phoneDigits(null)).toBe("");
  });

  it("uses an Instagram chat's shared number, never its Instagram id", () => {
    const base = { id: "c1", name: "@asha", channelId: "ch1", leadPhone: null, handle: null, lastMessage: "hi" };
    expect(conversationEvent("lead.created", { ...base, phone: "17841400000000001", platform: "instagram" } as never).phone).toBe("");
    expect(conversationEvent("lead.created", { ...base, phone: "17841400000000001", platform: "instagram", leadPhone: "919876500001" } as never).phone).toBe("919876500001");
    expect(conversationEvent("lead.created", { ...base, phone: "919876500001", platform: "whatsapp" } as never).phone).toBe("919876500001");
  });
});

describe("announce()", () => {
  it("does nothing until the server installs delivery, then reaches it", async () => {
    const { announce, setAnnouncer } = await import("../integrations/delivery");
    setAnnouncer(undefined);
    expect(() => announce(lead)).not.toThrow();

    const seen: unknown[] = [];
    setAnnouncer(e => { seen.push(e.key); });
    announce(lead);
    expect(seen).toEqual(["lead.created"]);

    setAnnouncer(() => { throw new Error("tool down"); });
    expect(() => announce(lead)).not.toThrow();   // never breaks a hand-off or an opt-out
    setAnnouncer(undefined);
  });
});

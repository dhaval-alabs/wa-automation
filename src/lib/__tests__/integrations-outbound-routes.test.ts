// Connecting a tool Mindbird sends to (Slack, Pipedrive, Freshsales) through
// /api/admin/integrations: checked live before anything is saved, only the
// events it supports, no webhook URL, and a test the admin can run.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
// Plan gates are tested in entitlements.test.ts; these tests are about the route itself.
vi.mock("../featuregate", () => ({
  featureGate: async () => null, countGate: async () => null, tenantRowCount: async () => 0,
  trialRecipientsLeft: async () => null, callerEntitlements: async () => null,
}));


const h = vi.hoisted(() => ({
  saved: [] as { kind: string; config: Record<string, string>; secrets: Record<string, string> }[],
  stored: null as null | { row: Record<string, unknown>; secrets: Record<string, string> },
  list: [] as Record<string, unknown>[],
  base: "https://portal.example" as string | null,
}));

vi.mock("../integrations/store", () => ({
  listIntegrations: async () => h.list,
  getIntegrationWithSecrets: async () => h.stored,
  saveIntegration: async (p: { kind: string; config: Record<string, string>; secrets: Record<string, string> }) => { h.saved.push(p); return { id: "i1", kind: p.kind }; },
  setIntegrationPaused: async () => {},
  deleteIntegration: async () => {},
  recentEvents: async () => [],
  newInboundToken: () => "new-token-0123456789abcdef",
  connectedWithSecrets: async () => [],
}));
vi.mock("../auth", () => ({ currentUser: async () => ({ email: "a@x.com", role: "admin", tenantId: "t1" }), requireRoleAdmin: async () => true }));
vi.mock("../routescope", () => ({ scoped: <T,>(handler: T) => handler }));
vi.mock("../team", () => ({ logActivity: () => {} }));
vi.mock("../links", () => ({ trackingOrigin: () => h.base, siteUrl: () => "https://portal.example", siteUrlUsable: () => true }));
vi.mock("../tenantsecrets", () => ({ secretStates: async () => [] }));

const SLACK = "https://hooks.slack.com/services/T000/B000/xyz";
let posted: string[] = [];
beforeEach(() => {
  h.saved = []; h.stored = null; h.list = []; h.base = "https://portal.example"; posted = [];
  vi.stubGlobal("fetch", async (url: string) => {
    posted.push(String(url));
    if (/hooks\.slack\.com/.test(url)) return new Response("ok");
    if (/users\/me/.test(url)) return new Response(JSON.stringify({ data: { name: "Priya", company_name: "Acme" } }));
    return new Response("not found", { status: 404 });
  });
});
afterEach(() => { vi.unstubAllGlobals(); });

const admin = await import("../../app/api/admin/integrations/route");
const connect = (body: object) => admin.POST(new Request("https://portal.example/api/admin/integrations", { method: "POST", body: JSON.stringify(body) }));
const patch = (body: object) => admin.PATCH(new Request("https://portal.example/api/admin/integrations", { method: "PATCH", body: JSON.stringify(body) }));

describe("connecting a tool Mindbird sends to", () => {
  it("refuses a URL that is not Slack's, and saves nothing", async () => {
    const res = await connect({ kind: "slack", secrets: { webhookUrl: "https://evil.test/hook" } });
    expect(res.status).toBe(400);
    expect((await res.json()).error).toMatch(/not a Slack webhook URL/);
    expect(h.saved).toEqual([]);
    expect(posted).toEqual([]);
  });

  it("checks Slack live, sends every event by default, and has no webhook URL of its own", async () => {
    const res = await connect({ kind: "slack", secrets: { webhookUrl: SLACK } });
    expect(res.status).toBe(200);
    const d = await res.json();
    expect(d.detail).toMatch(/posted a message in your Slack channel/);
    expect(d.webhookUrl).toBe("");
    expect(posted).toEqual([SLACK]);
    expect(h.saved[0].config.events).toBe("lead.created,chat.escalated,contact.opted_out");
    expect(h.saved[0].secrets.webhookUrl).toBe(SLACK);
  });

  it("keeps only events the tool supports, and refuses none", async () => {
    await connect({ kind: "slack", config: { events: ["chat.escalated", "shopify.order_created"] }, secrets: { webhookUrl: SLACK } });
    expect(h.saved[0].config.events).toBe("chat.escalated");
    const res = await connect({ kind: "slack", config: { events: [] }, secrets: { webhookUrl: SLACK } });
    expect(res.status).toBe(400);
    expect((await res.json()).error).toBe("Pick at least one event to send.");
  });

  it("does not need Mindbird's public address, which only tools that send us events do", async () => {
    h.base = null;
    expect((await connect({ kind: "pipedrive", secrets: { apiToken: "pd" } })).status).toBe(200);
    expect((await connect({ kind: "woocommerce" })).status).toBe(400);
  });

  it("shows no webhook URL for a connected tool Mindbird sends to", async () => {
    h.list = [{ id: "i1", tenantId: "t1", kind: "slack", status: "connected", config: {} }];
    h.stored = { row: h.list[0], secrets: { token: "tok-0123456789abcdefghij", webhookUrl: SLACK } };
    const d = await (await admin.GET(new Request("https://portal.example/api/admin/integrations"))).json();
    expect(d.integrations[0].webhookUrl).toBe("");
    expect(JSON.stringify(d)).not.toContain(SLACK);
  });
});

describe("Send a test", () => {
  it("posts in the Slack channel with what is saved", async () => {
    h.stored = { row: { id: "i1", kind: "slack", config: {} }, secrets: { token: "t", webhookUrl: SLACK } };
    const res = await patch({ kind: "slack", test: true });
    expect(res.status).toBe(200);
    expect(posted).toEqual([SLACK]);
  });

  it("says so when the tool is not connected, and only tests tools Mindbird sends to", async () => {
    expect((await patch({ kind: "pipedrive", test: true })).status).toBe(404);
    expect((await patch({ kind: "shopify", test: true })).status).toBe(400);
  });
});

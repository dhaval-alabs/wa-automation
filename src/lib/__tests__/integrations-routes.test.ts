// The two doors: where tools deliver (/api/integrations/<token>) and where a
// business connects them (/api/admin/integrations).
import { describe, it, expect, vi, beforeEach } from "vitest";
// Plan gates are tested in entitlements.test.ts; these tests are about the route itself.
vi.mock("../featuregate", () => ({
  featureGate: async () => null, countGate: async () => null, tenantRowCount: async () => 0,
  trialRecipientsLeft: async () => null, callerEntitlements: async () => null,
}));

import { createHmac } from "crypto";

const h = vi.hoisted(() => ({
  conn: null as null | { row: Record<string, unknown>; secrets: Record<string, string> },
  noted: [] as unknown[],
  ingested: [] as unknown[],
  saved: [] as { kind: string; config: Record<string, string>; secrets: Record<string, string> }[],
  role: "admin",
  fetches: [] as string[],
  calendlyStatus: 401,
  enforcement: true,
}));

vi.mock("../integrations/store", () => ({
  findByToken: async (t: string) => (t === "tok-good-0123456789abcdef" ? h.conn : null),
  noteActivity: async (_r: unknown, p: unknown) => { h.noted.push(p); },
  listIntegrations: async () => [],
  getIntegrationWithSecrets: async () => null,
  saveIntegration: async (p: { kind: string; config: Record<string, string>; secrets: Record<string, string> }) => { h.saved.push(p); return { id: "i1", kind: p.kind }; },
  setIntegrationPaused: async () => {},
  deleteIntegration: async () => {},
  recentEvents: async () => [],
  newInboundToken: () => "new-token-0123456789abcdef",
}));
vi.mock("../integrations/ingest", () => ({
  ingestEvents: async (_r: unknown, events: unknown[]) => { h.ingested.push(...events); return events.map(() => ({ outcome: "processed" })); },
}));
vi.mock("../ratelimit", () => ({ rateLimit: async () => ({ allowed: true, retryAfterSec: 0 }), clientIp: () => "203.0.113.9" }));
vi.mock("../tenantcontext", () => ({ withTenantIfEnabled: async (_t: string, fn: () => Promise<unknown>) => fn(), enforcementEnabled: () => h.enforcement }));
vi.mock("../auth", () => ({ currentUser: async () => ({ email: "a@x.com", role: h.role, tenantId: "t1" }), requireRoleAdmin: async () => h.role === "admin" }));
vi.mock("../routescope", () => ({ scoped: <T,>(handler: T) => handler }));
vi.mock("../team", () => ({ logActivity: () => {} }));
vi.mock("../links", () => ({ trackingOrigin: () => "https://portal.example" }));
vi.mock("../tenantsecrets", () => ({ secretStates: async () => [] }));
vi.mock("../extfetch", () => ({
  TIMEOUT: 10_000,
  extFetch: async (url: string) => { h.fetches.push(url); return { ok: h.calendlyStatus < 300, status: h.calendlyStatus, json: async () => ({}) }; },
}));

const inbound = await import("../../app/api/integrations/[token]/route");
const admin = await import("../../app/api/admin/integrations/route");

const deliver = (token: string, raw: string, headers: Record<string, string>) =>
  inbound.POST(new Request(`https://portal.example/api/integrations/${token}`, { method: "POST", body: raw, headers }), { params: Promise.resolve({ token }) });
const shopifyConn = (status = "connected") => ({ row: { id: "i1", tenantId: "t1", kind: "shopify", status, config: {} }, secrets: { token: "tok", signingKey: "shpkey" } });
const order = JSON.stringify({ name: "#1", billing_address: { phone: "9876500001" } });
const signedHeaders = (raw: string) => ({ "content-type": "application/json", "x-shopify-topic": "orders/create", "x-shopify-webhook-id": "w1", "x-shopify-hmac-sha256": createHmac("sha256", "shpkey").update(raw).digest("base64") });

beforeEach(() => { h.conn = shopifyConn(); h.noted = []; h.ingested = []; h.saved = []; h.role = "admin"; h.fetches = []; h.calendlyStatus = 401; h.enforcement = true; });

describe("POST /api/integrations/<token>", () => {
  it("is a 404 for a URL that belongs to no connection", async () => {
    expect((await deliver("tok-unknown-0123456789ab", order, signedHeaders(order))).status).toBe(404);
  });

  it("refuses a bad signature, and records why on the connection", async () => {
    const res = await deliver("tok-good-0123456789abcdef", order, { ...signedHeaders(order), "x-shopify-hmac-sha256": "forged" });
    expect(res.status).toBe(401);
    expect(h.noted).toEqual([{ error: expect.stringMatching(/did not match/) }]);
    expect(h.ingested).toEqual([]);
  });

  it("acts on an authentic delivery, and tells the sender counts — never the business's automations", async () => {
    const res = await deliver("tok-good-0123456789abcdef", order, signedHeaders(order));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, received: 1, processed: 1 });
    expect(h.ingested).toEqual([expect.objectContaining({ eventKey: "shopify.order_created", phone: "919876500001" })]);
  });

  it("refuses a customer business's events while tenant isolation is off, so nothing can cross businesses", async () => {
    h.enforcement = false;
    const res = await deliver("tok-good-0123456789abcdef", order, signedHeaders(order));
    expect(res.status).toBe(503);
    expect(h.ingested).toEqual([]);
    expect(h.noted).toEqual([{ error: expect.stringMatching(/tenant isolation is off/) }]);
  });

  it("still runs the company's own events with isolation off, as everything else does", async () => {
    h.enforcement = false;
    h.conn = { ...shopifyConn(), row: { ...shopifyConn().row, tenantId: "00000000-0000-0000-0000-000000000001" } };
    expect((await deliver("tok-good-0123456789abcdef", order, signedHeaders(order))).status).toBe(200);
  });

  it("refuses an oversized body before reading anything else", async () => {
    const res = await deliver("tok-good-0123456789abcdef", "x".repeat(1_000_001), signedHeaders("x"));
    expect(res.status).toBe(413);
  });

  it("answers 200 while paused, so the tool does not switch its webhook off", async () => {
    h.conn = shopifyConn("paused");
    const res = await deliver("tok-good-0123456789abcdef", order, signedHeaders(order));
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ paused: true });
    expect(h.ingested).toEqual([]);
  });

  it("answers WooCommerce's unsigned save-time ping, or the merchant cannot save", async () => {
    h.conn = { row: { id: "i2", tenantId: "t1", kind: "woocommerce", status: "connected", config: {} }, secrets: { token: "tok", webhookSecret: "s" } };
    const res = await deliver("tok-good-0123456789abcdef", "webhook_id=7", { "content-type": "application/x-www-form-urlencoded" });
    expect(res.status).toBe(200);
    expect(h.ingested).toEqual([]);
  });
});

describe("/api/admin/integrations", () => {
  const connect = (body: object) => admin.POST(new Request("https://portal.example/api/admin/integrations", { method: "POST", body: JSON.stringify(body), headers: { "content-type": "application/json" } }));

  it("is for admins only", async () => {
    h.role = "member";
    expect((await connect({ kind: "woocommerce" })).status).toBe(403);
    expect((await admin.GET(new Request("https://portal.example/api/admin/integrations"))).status).toBe(403);
  });

  it("refuses tools that are not connectable yet", async () => {
    for (const kind of ["hubspot", "zoho_crm", "leadsquared", "nope"]) expect((await connect({ kind })).status, kind).toBe(400);
  });

  it("generates the secret to paste into the tool, and keeps only declared fields", async () => {
    const res = await connect({ kind: "woocommerce", config: { tags: "VIP", evil: "x" }, secrets: { sneaky: "y" } });
    expect(res.status).toBe(200);
    const saved = h.saved[0];
    expect(saved.config).toEqual({ tags: "VIP" });
    expect(saved.secrets.webhookSecret).toMatch(/^[A-Za-z0-9_-]{32}$/);
    expect(saved.secrets).not.toHaveProperty("sneaky");
    expect((await res.json()).webhookUrl).toBe("https://portal.example/api/integrations/new-token-0123456789abcdef");
  });

  it("asks for required credentials", async () => {
    const res = await connect({ kind: "calendly", config: {}, secrets: {} });
    expect(res.status).toBe(400);
    expect((await res.json()).error).toMatch(/Personal access token/);
    expect(h.fetches).toEqual([]);
  });

  it("connects Shopify before its signing key exists — Shopify shows the key only after a webhook does", async () => {
    expect((await connect({ kind: "shopify", config: {}, secrets: {} })).status).toBe(200);
    expect(h.saved[0].secrets).not.toHaveProperty("signingKey");
  });

  it("saves nothing when the tool rejects the credentials", async () => {
    h.calendlyStatus = 401;
    const res = await connect({ kind: "calendly", secrets: { apiToken: "bad" } });
    expect(res.status).toBe(400);
    expect((await res.json()).error).toMatch(/rejected the token/);
    expect(h.saved).toEqual([]);
  });
});

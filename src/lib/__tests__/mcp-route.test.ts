import { describe, it, expect, vi, beforeEach } from "vitest";
// Plan gates are tested in entitlements.test.ts; these tests are about the route itself.
vi.mock("../featuregate", () => ({
  featureGate: async () => null, countGate: async () => null, tenantRowCount: async () => 0,
  trialRecipientsLeft: async () => null, callerEntitlements: async () => null,
}));


const h = vi.hoisted(() => ({
  principal: { tenantId: "t1", keyId: "k1", source: "tenant-key", scopes: ["contacts"] } as Record<string, unknown> | null,
  enforcement: true,
  ranInTenant: null as string | null,
}));

vi.mock("@/lib/apikeys", async (orig) => ({
  ...(await orig<typeof import("@/lib/apikeys")>()),
  resolveApiKey: async () => h.principal,
  resolveAnyKey: async () => h.principal,
}));
vi.mock("@/lib/ratelimit", () => ({ rateLimit: async () => ({ allowed: true }), apiPerKey: () => ({ limit: 60, windowSec: 60 }) }));
vi.mock("@/lib/tenantcontext", () => ({
  enforcementEnabled: () => h.enforcement,
  withTenantIfEnabled: async (t: string, fn: () => Promise<unknown>) => { h.ranInTenant = t; return fn(); },
}));
vi.mock("@/lib/team", () => ({ logActivity: () => undefined }));

const { POST } = await import("../../app/api/mcp/route");

const call = (body: unknown, auth = "Bearer ak_live_x") =>
  POST(new Request("http://x/api/mcp", { method: "POST", headers: { "Content-Type": "application/json", Authorization: auth }, body: JSON.stringify(body) }));

beforeEach(() => {
  h.principal = { tenantId: "t1", keyId: "k1", source: "tenant-key", scopes: ["contacts"] };
  h.enforcement = true; h.ranInTenant = null;
});

describe("authentication", () => {
  it("refuses a key that does not resolve — a revoked key is a resolve failure", async () => {
    h.principal = null;
    const res = await call({ jsonrpc: "2.0", id: 1, method: "tools/list" });
    expect(res.status).toBe(401);
  });
});

describe("tenant isolation", () => {
  it("runs inside the tenant the KEY names", async () => {
    await call({ jsonrpc: "2.0", id: 1, method: "tools/list" });
    expect(h.ranInTenant).toBe("t1");
  });

  it("REFUSES to serve a real tenant when enforcement is off", async () => {
    // Without the switch, withTenantIfEnabled is a plain call and every tool
    // runs on the service client. Degrading here is the leak this exists to
    // prevent, so it must refuse.
    h.enforcement = false;
    const res = await call({ jsonrpc: "2.0", id: 1, method: "tools/list" });
    expect(res.status).toBe(503);
    expect(JSON.stringify(await res.json())).toMatch(/MINDBIRD_TENANT_DB/);
  });
});

describe("the protocol", () => {
  it("answers initialize with a protocol version", async () => {
    const body = await (await call({ jsonrpc: "2.0", id: 1, method: "initialize" })).json();
    expect(body.result.protocolVersion).toBeTruthy();
    expect(body.result.serverInfo.name).toMatch(/mindbird/i);
  });

  it("lists only the tools this key's scopes cover", async () => {
    const body = await (await call({ jsonrpc: "2.0", id: 1, method: "tools/list" })).json();
    const names = body.result.tools.map((t: { name: string }) => t.name);
    expect(names).toContain("contacts_list");
    expect(names.some((n: string) => n.startsWith("chats_"))).toBe(false);
  });

  it("returns a JSON-RPC error for a malformed body, not a crash", async () => {
    const res = await call("just a string");
    expect(res.status).toBe(200);
    expect((await res.json()).error.code).toBe(-32600);
  });

  it("returns a JSON-RPC error for an unknown method", async () => {
    const body = await (await call({ jsonrpc: "2.0", id: 1, method: "nope" })).json();
    expect(body.error.code).toBe(-32601);
  });

  it("refuses a tool the key's scopes do not cover, as if it did not exist", async () => {
    const body = await (await call({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "chats_list", arguments: {} } })).json();
    expect(body.error.code).toBe(-32601);
  });
});

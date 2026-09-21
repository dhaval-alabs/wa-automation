// The token that carries tenant identity into the database.
//
// Migration 0085's policies are what actually enforce isolation, and they were
// verified against a real PostgreSQL. What this file guards is the half that
// lives in TypeScript: that the token says the right things. Two claims are
// load-bearing and both fail silently if wrong.
//
//   role       — must be "authenticated". The policies are granted TO
//                authenticated; "service_role" would BYPASS every one of them
//                while the client still looked tenant-scoped. That is the worst
//                available outcome: isolation that appears to work.
//   tenant_id  — what the policies compare against, and what the column default
//                uses to attribute inserts.
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { jwtVerify, decodeJwt } from "jose";

// Records how the client is constructed. The real createClient makes no
// network call, but the HEADERS it is given are the thing under test here.
const calls = vi.hoisted(() => ({ list: [] as { url: string; key: string; opts: Record<string, never> }[] }));
vi.mock("@supabase/supabase-js", () => ({
  createClient: (url: string, key: string, opts: Record<string, never>) => {
    calls.list.push({ url, key, opts });
    return { __client: true };
  },
}));

const SECRET = "s".repeat(48);
const A = "00000000-0000-0000-0000-000000000001";
const B = "22222222-2222-2222-2222-222222222222";

async function load() {
  const mod = await import("../tenantdb");
  mod.clearTenantDbCache();
  return mod;
}

beforeEach(() => {
  process.env.SUPABASE_JWT_SECRET = SECRET;
  process.env.NEXT_PUBLIC_SUPABASE_URL = "https://example.supabase.co";
  // Supabase's gateway validates the `apikey` header against the project's own
  // keys, so a client cannot be built without one. tenantDb used to send the
  // signed token there, which the gateway rejects with 401 before PostgREST
  // ever sees the JWT — the bug that emptied the portal on 18 Sep.
  process.env.SUPABASE_SERVICE_KEY = "service-key";
  calls.list.length = 0;
});
afterEach(async () => { (await import("../tenantdb")).clearTenantDbCache(); });

describe("the tenant token", () => {
  it("carries the tenant, and verifies against the project secret", async () => {
    const { tenantToken } = await load();
    const { payload } = await jwtVerify(await tenantToken(A), new TextEncoder().encode(SECRET));
    expect(payload.tenant_id).toBe(A);
  });

  it("claims role=authenticated, NOT service_role", async () => {
    // The assertion this whole mechanism rests on. service_role has BYPASSRLS,
    // so getting this wrong would produce a client that silently sees every
    // tenant while every test about tenant ids still passed.
    const { tenantToken } = await load();
    const payload = decodeJwt(await tenantToken(A));
    expect(payload.role).toBe("authenticated");
    expect(payload.role).not.toBe("service_role");
  });

  it("expires, and within ten minutes", async () => {
    const { tenantToken } = await load();
    const payload = decodeJwt(await tenantToken(A));
    const ttl = (payload.exp as number) - (payload.iat as number);
    expect(ttl).toBeGreaterThan(0);
    expect(ttl).toBeLessThanOrEqual(600);
  });

  it("gives different tenants different tokens", async () => {
    const { tenantToken } = await load();
    expect(decodeJwt(await tenantToken(A)).tenant_id).toBe(A);
    expect(decodeJwt(await tenantToken(B)).tenant_id).toBe(B);
  });

  it("does not verify against the wrong secret", async () => {
    const { tenantToken } = await load();
    const token = await tenantToken(A);
    await expect(jwtVerify(token, new TextEncoder().encode("x".repeat(48)))).rejects.toThrow();
  });
});

describe("refusing to hand back an unscoped client", () => {
  it("throws when the secret is missing, rather than falling back", async () => {
    // Falling back to the service key would return a client that bypasses every
    // policy while the call site believes it is confined. Loud failure is the
    // only safe behaviour.
    delete process.env.SUPABASE_JWT_SECRET;
    const { tenantDb } = await load();
    await expect(tenantDb(A)).rejects.toThrow(/SUPABASE_JWT_SECRET/);
  });

  it("throws when the secret is too short for HS256", async () => {
    process.env.SUPABASE_JWT_SECRET = "short";
    const { tenantDb } = await load();
    await expect(tenantDb(A)).rejects.toThrow(/too short/);
  });

  it("throws on an empty tenant id instead of signing a claimless token", async () => {
    // A token with tenant_id "" makes current_tenant() NULL, which under the
    // policies means "see nothing" — an empty inbox rather than an error.
    const { tenantDb } = await load();
    await expect(tenantDb("")).rejects.toThrow(/requires a tenant/);
  });

  it("reports availability without throwing, so callers can degrade", async () => {
    const { tenantDbAvailable } = await load();
    expect(tenantDbAvailable()).toBe(true);
    delete process.env.SUPABASE_JWT_SECRET;
    expect(tenantDbAvailable()).toBe(false);
    process.env.SUPABASE_JWT_SECRET = "short";
    expect(tenantDbAvailable()).toBe(false);
  });
});

describe("caching", () => {
  it("reuses one client per tenant", async () => {
    const { tenantDb } = await load();
    expect(await tenantDb(A)).toBe(await tenantDb(A));
  });

  it("does not hand one tenant another's client", async () => {
    const { tenantDb } = await load();
    expect(await tenantDb(A)).not.toBe(await tenantDb(B));
  });

  it("clearing the cache issues a fresh client", async () => {
    const { tenantDb, clearTenantDbCache } = await load();
    const first = await tenantDb(A);
    clearTenantDbCache();
    expect(await tenantDb(A)).not.toBe(first);
  });
});

describe("the gateway key", () => {
  const last = () => calls.list.at(-1)!;

  it("goes in apikey, with the tenant token in Authorization", async () => {
    // Pinned because the two are NOT interchangeable on Supabase and the old
    // code sent the same value in both. Measured against the live project:
    // token-as-apikey → 401 "Invalid API key", never reaching PostgREST, which
    // surfaces through supabase-js as empty data rather than as an error.
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = "anon-abc";
    const { tenantDb } = await load();
    await tenantDb(A);
    const { key, opts } = last();
    const headers = (opts as unknown as { global: { headers: Record<string, string> } }).global.headers;
    expect(key).toBe("anon-abc");
    expect(headers.apikey).toBe("anon-abc");
    expect(headers.Authorization).toMatch(/^Bearer ey/);
    expect(headers.Authorization).not.toContain("anon-abc");
    delete process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  });

  it("carries a token for the RIGHT tenant in Authorization", async () => {
    const { tenantDb } = await load();
    await tenantDb(B);
    const headers = (last().opts as unknown as { global: { headers: Record<string, string> } }).global.headers;
    const claims = decodeJwt(headers.Authorization.replace("Bearer ", ""));
    expect(claims.tenant_id).toBe(B);
    expect(claims.role).toBe("authenticated");
  });

  it("prefers the anon key over the service key", async () => {
    // The anon key is the one meant for this header and carries no privileges.
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = "anon-abc";
    const { tenantDb } = await load();
    await tenantDb(A);
    expect(last().key).toBe("anon-abc");
    delete process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  });

  it("refuses to build a client with no gateway key at all", async () => {
    delete process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
    delete process.env.SUPABASE_SERVICE_KEY;
    const { tenantDb } = await load();
    await expect(tenantDb(A)).rejects.toThrow(/gateway/i);
  });
});

// The preflight exists because of a failure that produced NO signal at all.
//
// On 18 Sep a wrong SUPABASE_JWT_SECRET made current_tenant() NULL, every RLS
// policy match nothing, and every table read back empty — with no error, no
// 500 and no failed health check. These tests are therefore mostly about the
// FAILURE paths: a preflight that only knows how to say "fine" would have
// passed on the day it was needed.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const SECRET = "s".repeat(48);

let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(() => {
  process.env.SUPABASE_JWT_SECRET = SECRET;
  process.env.NEXT_PUBLIC_SUPABASE_URL = "https://example.supabase.co";
  // The gateway key. Required since the apikey fix: Supabase validates this
  // header against the project's own keys, so the probe cannot be made at all
  // without one.
  process.env.SUPABASE_SERVICE_KEY = "service-key";
  delete process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  fetchMock = vi.fn();
  vi.stubGlobal("fetch", fetchMock);
  vi.resetModules();
});
afterEach(() => vi.unstubAllGlobals());

const reply = (status: number, body: unknown) =>
  fetchMock.mockResolvedValue({
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
    text: async () => JSON.stringify(body),
  });

async function load() {
  const m = await import("../tenantpreflight");
  m.clearPreflightCache();
  return m;
}

describe("a healthy round trip", () => {
  it("passes when Postgres saw the tenant we signed, as authenticated", async () => {
    const { verifyTenantDb, PROBE_TENANT_ID } = await load();
    reply(200, [{ seen_tenant: PROBE_TENANT_ID, seen_role: "authenticated" }]);
    expect(await verifyTenantDb()).toEqual({ ok: true, role: "authenticated" });
  });

  it("signs for a synthetic tenant that owns no data", async () => {
    // A bug in here must not be able to touch a real business's rows even in
    // principle, so the probe id belongs to nobody.
    const { PROBE_TENANT_ID } = await load();
    expect(PROBE_TENANT_ID).toBe("11111111-1111-1111-1111-111111111111");
    expect(PROBE_TENANT_ID).not.toBe("00000000-0000-0000-0000-000000000001");
  });

  it("sends a PROJECT key as apikey and the tenant token as Authorization", async () => {
    // These are not interchangeable on Supabase. The gateway validates apikey
    // against the project's own keys and rejects anything else with 401 before
    // PostgREST sees the request — so sending the signed token there means the
    // JWT is never even evaluated. The previous version of this test asserted
    // the two headers were EQUAL, which pinned the bug in place.
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = "anon-key-abc";
    const { verifyTenantDb, PROBE_TENANT_ID } = await load();
    reply(200, [{ seen_tenant: PROBE_TENANT_ID, seen_role: "authenticated" }]);
    await verifyTenantDb();
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toContain("/rest/v1/rpc/mindbird_tenant_probe");
    expect(init.headers.apikey).toBe("anon-key-abc");
    expect(init.headers.Authorization).toMatch(/^Bearer ey/);
    expect(init.headers.apikey).not.toBe(init.headers.Authorization.replace("Bearer ", ""));
    delete process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  });

  it("distinguishes a gateway rejection from a bad signature", async () => {
    // Same HTTP status, opposite fixes: one is a header, one is a secret.
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = "anon-key-abc";
    const { verifyTenantDb } = await load();
    fetchMock.mockResolvedValue({
      ok: false, status: 401,
      json: async () => ({ message: "Invalid API key" }),
      text: async () => JSON.stringify({ message: "Invalid API key" }),
    });
    const v = await verifyTenantDb(true);
    expect(v.ok).toBe(false);
    expect(!v.ok && v.reason).toMatch(/gateway/i);
    expect(!v.ok && v.fix).toMatch(/apikey header/);
    delete process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  });
});

describe("the 18 Sep failure, and the others near it", () => {
  it("catches the claim never arriving — current_tenant() NULL", async () => {
    // THE regression test. This exact response is what production would have
    // returned on 18 Sep, and it must not read as healthy.
    const { verifyTenantDb } = await load();
    reply(200, [{ seen_tenant: null, seen_role: "authenticated" }]);
    const v = await verifyTenantDb();
    expect(v.ok).toBe(false);
    expect(!v.ok && v.reason).toMatch(/did not reach Postgres|NULL/i);
    expect(!v.ok && v.fix).toMatch(/SUPABASE_JWT_SECRET/);
  });

  it("catches a signature the project cannot verify", async () => {
    const { verifyTenantDb } = await load();
    reply(401, { code: "PGRST301", message: "No suitable key or wrong key type" });
    const v = await verifyTenantDb();
    expect(v.ok).toBe(false);
    expect(!v.ok && v.reason).toMatch(/could not verify/i);
    expect(!v.ok && v.fix).toMatch(/SUPABASE_JWT_SECRET does not match/);
    // Measured against the live project: the secret works as RAW utf-8 and is
    // rejected if base64-decoded first. Saying so turns a two-hour hunt into a
    // one-line fix.
    expect(!v.ok && v.fix).toMatch(/RAW|base64/i);
  });

  it("catches the wrong ROLE, which would look scoped and be subject to nothing", async () => {
    // 0085's policies are granted TO authenticated. Under service_role they do
    // not apply, so the client is unconfined while every symptom looks normal —
    // strictly worse than the empty-table failure, because it is invisible AND
    // permissive.
    const { verifyTenantDb, PROBE_TENANT_ID } = await load();
    reply(200, [{ seen_tenant: PROBE_TENANT_ID, seen_role: "service_role" }]);
    const v = await verifyTenantDb();
    expect(v.ok).toBe(false);
    expect(!v.ok && v.reason).toMatch(/service_role/);
  });

  it("catches a claim that arrived as a DIFFERENT tenant", async () => {
    const { verifyTenantDb } = await load();
    reply(200, [{ seen_tenant: "99999999-9999-9999-9999-999999999999", seen_role: "authenticated" }]);
    const v = await verifyTenantDb();
    expect(v.ok).toBe(false);
    expect(!v.ok && v.fix).toMatch(/Do not enable enforcement/);
  });

  it("names the migration when the probe function is absent", async () => {
    const { verifyTenantDb } = await load();
    reply(404, { message: "not found" });
    const v = await verifyTenantDb();
    expect(v.ok).toBe(false);
    expect(!v.ok && v.fix).toMatch(/0092/);
  });

  it("refuses before signing when the secret is missing or too short", async () => {
    const { verifyTenantDb } = await load();
    process.env.SUPABASE_JWT_SECRET = "tooshort";
    const v = await verifyTenantDb(true);
    expect(v.ok).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();   // no pointless network call
  });

  it("survives Supabase being unreachable", async () => {
    const { verifyTenantDb } = await load();
    fetchMock.mockRejectedValue(new Error("ECONNREFUSED"));
    const v = await verifyTenantDb();
    expect(v.ok).toBe(false);
    expect(!v.ok && v.reason).toMatch(/Could not reach Supabase/);
  });
});

describe("caching", () => {
  it("does not re-probe a healthy result on every call", async () => {
    const { verifyTenantDb, PROBE_TENANT_ID } = await load();
    reply(200, [{ seen_tenant: PROBE_TENANT_ID, seen_role: "authenticated" }]);
    await verifyTenantDb();
    await verifyTenantDb();
    await verifyTenantDb();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("collapses a concurrent burst into one probe", async () => {
    const { verifyTenantDb, PROBE_TENANT_ID } = await load();
    reply(200, [{ seen_tenant: PROBE_TENANT_ID, seen_role: "authenticated" }]);
    await Promise.all([verifyTenantDb(), verifyTenantDb(), verifyTenantDb()]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("re-probes when forced, so a corrected secret can be confirmed at once", async () => {
    const { verifyTenantDb, PROBE_TENANT_ID } = await load();
    reply(200, [{ seen_tenant: null, seen_role: "authenticated" }]);
    expect((await verifyTenantDb()).ok).toBe(false);
    reply(200, [{ seen_tenant: PROBE_TENANT_ID, seen_role: "authenticated" }]);
    expect((await verifyTenantDb(true)).ok).toBe(true);
  });

  it("caches a BROKEN verdict for less time than a healthy one", async () => {
    // So that fixing the secret takes effect in seconds rather than needing a
    // redeploy — the opposite bias to a normal cache, on purpose.
    const src = (await import("fs")).readFileSync(
      (await import("path")).join(__dirname, "../tenantpreflight.ts"), "utf8");
    const ok = Number(src.match(/OK_TTL_MS\s*=\s*([\d_]+)/)![1].replace(/_/g, ""));
    const fail = Number(src.match(/FAIL_TTL_MS\s*=\s*([\d_]+)/)![1].replace(/_/g, ""));
    expect(fail).toBeLessThan(ok);
  });
});

describe("the claims must match what tenantDb signs", () => {
  it("uses role=authenticated and tenant_id, exactly as tenantdb.ts does", async () => {
    // If these drift the preflight stops testing the real thing while still
    // reporting healthy — the worst available outcome for a check like this.
    const { readFileSync } = await import("fs");
    const { join } = await import("path");
    const pre = readFileSync(join(__dirname, "../tenantpreflight.ts"), "utf8");
    const dbf = readFileSync(join(__dirname, "../tenantdb.ts"), "utf8");
    const claims = /new SignJWT\(\{\s*role:\s*"authenticated",\s*tenant_id:/;
    expect(pre).toMatch(claims);
    expect(dbf).toMatch(claims);
    expect(pre).toMatch(/setProtectedHeader\(\{\s*alg:\s*"HS256"\s*\}\)/);
    expect(dbf).toMatch(/setProtectedHeader\(\{\s*alg:\s*"HS256"\s*\}\)/);
  });
});

describe("how it reads on the owner's Health board", () => {
  const OK = { ok: true as const, role: "authenticated" };
  const BAD = { ok: false as const, reason: "The tenant claim did not reach Postgres", fix: "Check SUPABASE_JWT_SECRET." };

  it("verified and ON — the only fully healthy state", async () => {
    const { isolationCheck } = await load();
    expect(isolationCheck(OK, true)).toEqual({ ok: true, warn: false, detail: expect.stringContaining("reaches Postgres") });
  });

  it("verified but OFF — warns, because tenants are not confined yet", async () => {
    // Green here would be a lie: nothing is broken, but nothing is protected
    // either, and this is the gate on onboarding a second tenant.
    const { isolationCheck } = await load();
    const r = isolationCheck(OK, false);
    expect(r.ok).toBe(true);
    expect(r.warn).toBe(true);
    expect(r.detail).toMatch(/NOT confined/);
    expect(r.detail).toMatch(/safe to set MINDBIRD_TENANT_DB=on/);
  });

  it("broken and ON — the 18 Sep state, reported as a failure", async () => {
    const { isolationCheck } = await load();
    const r = isolationCheck(BAD, true);
    expect(r.ok).toBe(false);
    expect(r.warn).toBe(false);
    expect(r.detail).toMatch(/ON AND BROKEN/);
  });

  it("broken and OFF — warns, and says it would fail", async () => {
    // The state this check exists to make visible: the answer to "can I switch
    // this on?" available WITHOUT switching it on.
    const { isolationCheck } = await load();
    const r = isolationCheck(BAD, false);
    expect(r.ok).toBe(false);
    expect(r.warn).toBe(true);
    expect(r.detail).toMatch(/Would fail if switched on/);
  });

  it("always carries the fix, not just the symptom", async () => {
    const { isolationCheck } = await load();
    for (const on of [true, false]) expect(isolationCheck(BAD, on).detail).toMatch(/SUPABASE_JWT_SECRET/);
  });
});

// Per-tenant integration credentials.
//
// This module decides WHICH BUSINESS a server-to-server request acts as, so
// the failures worth testing are not "it doesn't work". They are:
//
//   • a key resolving to the wrong tenant
//   • a key working somewhere it was not granted
//   • a revoked key still working
//   • a database problem turning into "authenticated" rather than "no"
//
// and, above all, the one that happened when these routes were converted: the
// handler's own key check was deleted because the wrapper does it now, and the
// entire suite stayed green. So the wrapper's refusal is driven here, not
// asserted from the source text.
import { describe, it, expect, beforeEach, vi } from "vitest";

// One shared result the chain returns, so a test can say what the database
// "has" without a fixture layer.
let result: { data: unknown; error: unknown } = { data: null, error: null };
// What the query builder was asked for. Some of this module's guarantees are
// enforced by the QUERY rather than by code here — revocation in particular —
// so a mock that only returns rows cannot see whether they hold.
let calls: { fn: string; args: unknown[] }[] = [];

function chain(): Record<string, unknown> {
  const o: Record<string, unknown> = {};
  for (const m of ["from", "select", "eq", "is", "insert", "update", "order"]) {
    o[m] = (...args: unknown[]) => { calls.push({ fn: m, args }); return o; };
  }
  o.maybeSingle = async () => result;
  o.single = async () => result;
  // touchKey awaits .update().eq() directly.
  o.then = (res: (v: unknown) => unknown) => Promise.resolve(result).then(res);
  return o;
}

vi.mock("../supabase", () => ({ db: () => chain(), serviceDb: () => chain() }));

const COMPANY = "00000000-0000-0000-0000-000000000001";
const TENANT = "22222222-2222-2222-2222-222222222222";

async function load() {
  return import("../apikeys");
}

const req = (headers: Record<string, string> = {}, url = "https://x.test/api/broadcast") =>
  new Request(url, { method: "POST", headers });

beforeEach(() => {
  result = { data: null, error: null };
  calls = [];
  for (const v of ["BROADCAST_API_KEY", "CRM_API_KEY", "CRM_PANEL_TOKEN", "OTP_API_SECRET"]) {
    delete process.env[v];
  }
  vi.restoreAllMocks();
});

describe("hashing", () => {
  it("stores a hash, never anything reversible", async () => {
    const { hashKey } = await load();
    const h = hashKey("mb_live_abc");
    expect(h).toMatch(/^[0-9a-f]{64}$/);
    expect(h).not.toContain("mb_live");
    // Same key, same hash — otherwise no key would ever verify twice.
    expect(hashKey("mb_live_abc")).toBe(h);
    expect(hashKey("mb_live_abd")).not.toBe(h);
  });

  it("ignores surrounding whitespace, because a copied key carries it", async () => {
    const { hashKey } = await load();
    expect(hashKey("  mb_live_abc\n")).toBe(hashKey("mb_live_abc"));
  });
});

describe("what may be minted", () => {
  it("refuses a key that can do nothing", async () => {
    // It would authenticate and then be refused by every endpoint, which looks
    // exactly like a broken key.
    const { mintProblem } = await load();
    expect(mintProblem("Website", [])).toMatch(/at least one/i);
  });

  it("refuses an unnamed key", async () => {
    const { mintProblem } = await load();
    expect(mintProblem("", ["otp"])).toMatch(/name/i);
    expect(mintProblem("   ", ["otp"])).toMatch(/name/i);
  });

  it("refuses a permission that does not exist", async () => {
    // A typo'd scope would mint a key that silently matches no route.
    const { mintProblem } = await load();
    expect(mintProblem("Website", ["broadcastt"])).toMatch(/not a known permission/i);
    expect(mintProblem("Website", ["otp", "admin"])).toMatch(/admin/);
  });

  it("accepts a named key with real permissions", async () => {
    const { mintProblem } = await load();
    expect(mintProblem("Website OTP", ["otp"])).toBeNull();
    expect(mintProblem("Everything", ["broadcast", "contacts", "events", "crm", "otp"])).toBeNull();
  });
});

describe("where a credential is looked for", () => {
  it("reads every shape the thirteen routes accept", async () => {
    const { candidateCredentials } = await load();
    const c = candidateCredentials(req(
      { authorization: "Bearer aaa", "x-crm-token": "bbb", "x-otp-secret": "ccc" },
      "https://x.test/api/crm/thread?token=ddd",
    ));
    expect(c).toEqual(["aaa", "bbb", "ccc", "ddd"]);
  });

  it("drops empties and duplicates", async () => {
    const { candidateCredentials } = await load();
    expect(candidateCredentials(req({ authorization: "Bearer x", "x-crm-token": "x" }))).toEqual(["x"]);
    expect(candidateCredentials(req({ authorization: "" }))).toEqual([]);
    expect(candidateCredentials(req())).toEqual([]);
  });

  it("refuses to hash an oversized header", async () => {
    // Otherwise a caller could make the server sha256 a megabyte per request.
    const { candidateCredentials } = await load();
    expect(candidateCredentials(req({ authorization: `Bearer ${"a".repeat(5000)}` }))).toEqual([]);
  });
});

describe("resolving a caller", () => {
  it("nothing presented is nobody", async () => {
    const { resolveApiKey } = await load();
    expect(await resolveApiKey(req(), "broadcast")).toBeNull();
  });

  it("a wrong key is nobody", async () => {
    process.env.BROADCAST_API_KEY = "right";
    const { resolveApiKey } = await load();
    expect(await resolveApiKey(req({ authorization: "Bearer wrong" }), "broadcast")).toBeNull();
  });

  it("the platform key acts as the company, without touching the database", async () => {
    process.env.BROADCAST_API_KEY = "platform-key";
    // Any lookup would find this tenant — proving the env path returned first.
    result = { data: { id: "k1", tenant_id: TENANT, prefix: "mb_live_zzzz", scopes: ["broadcast"], last_used_at: null }, error: null };
    const { resolveApiKey, API_SCOPES } = await load();
    const p = await resolveApiKey(req({ authorization: "Bearer platform-key" }), "broadcast");
    expect(p?.tenantId).toBe(COMPANY);
    expect(p?.source).toBe("platform-env");
    // Gained a scopes list on 15 Oct for the MCP endpoint, which serves every
    // tool from one route and so cannot know the scope before parsing the
    // body. The platform credential is gated on the environment rather than
    // on a row, so it already bypassed per-key scoping — it holds them all.
    expect(p?.scopes).toEqual(API_SCOPES.map(s => s.key));
  });

  it("a minted key acts as ITS tenant, not the company", async () => {
    // The whole point: the credential names the business.
    result = { data: { id: "k1", tenant_id: TENANT, prefix: "mb_live_abcd", scopes: ["broadcast"], last_used_at: null }, error: null };
    const { resolveApiKey } = await load();
    const p = await resolveApiKey(req({ authorization: "Bearer mb_live_whatever" }), "broadcast");
    expect(p?.tenantId).toBe(TENANT);
    expect(p?.source).toBe("tenant-key");
    expect(p?.keyId).toBe("k1");
    // I7: without this, resolveApiKey could return scopes: [] for every
    // tenant key and the whole suite would still pass — while the MCP showed
    // every tenant an empty tool list.
    expect(p?.scopes).toEqual(["broadcast"]);
  });

  // ── Resolving WITHOUT naming a scope ──────────────────────────────────────
  //
  // resolveApiKey answers "may this credential do X?" and returns null when
  // it may not, which is right for the thirteen REST routes: each knows its
  // scope up front. The MCP endpoint serves every tool from one route and
  // cannot know the scope until the body is parsed, so asking it with a
  // hardcoded scope meant a crm-only key got 401 and the chat tools it
  // exists to reach were unreachable.
  describe("resolveAnyKey", () => {
    it("resolves a key on a scope it holds, without being told which", async () => {
      result = { data: { id: "k1", tenant_id: TENANT, prefix: "mb_live_abcd", scopes: ["crm"], last_used_at: null }, error: null };
      const { resolveAnyKey } = await load();
      const p = await resolveAnyKey(req({ authorization: "Bearer mb_live_whatever" }));
      expect(p?.tenantId).toBe(TENANT);
      expect(p?.scopes).toEqual(["crm"]);
    });

    it("still refuses a revoked or unknown key", async () => {
      result = { data: null, error: null };
      const { resolveAnyKey } = await load();
      expect(await resolveAnyKey(req({ authorization: "Bearer mb_live_nope" }))).toBe(null);
    });

    it("resolves a key holding NO scopes, so the caller can show it nothing", async () => {
      // An unprivileged key is not an invalid one. 401 would say the
      // credential is wrong; an empty tool list says what is true.
      result = { data: { id: "k1", tenant_id: TENANT, prefix: "mb_live_abcd", scopes: [], last_used_at: null }, error: null };
      const { resolveAnyKey } = await load();
      const p = await resolveAnyKey(req({ authorization: "Bearer mb_live_whatever" }));
      expect(p?.scopes).toEqual([]);
    });
  });

  it("a key is refused where it was not granted", async () => {
    // An OTP key for a website must not be able to broadcast to the whole list.
    result = { data: { id: "k1", tenant_id: TENANT, prefix: "mb_live_abcd", scopes: ["otp"], last_used_at: null }, error: null };
    const { resolveApiKey } = await load();
    expect(await resolveApiKey(req({ authorization: "Bearer mb_live_otponly" }), "broadcast")).toBeNull();
    expect((await resolveApiKey(req({ "x-otp-secret": "mb_live_otponly" }), "otp"))?.tenantId).toBe(TENANT);
  });

  it("a revoked key is nobody", async () => {
    // Revocation is enforced by the query's `revoked_at is null`, so a revoked
    // key simply finds no row.
    result = { data: null, error: null };
    const { resolveApiKey } = await load();
    expect(await resolveApiKey(req({ authorization: "Bearer mb_live_revoked" }), "broadcast")).toBeNull();
  });

  it("the lookup actually asks for a LIVE key, by hash", async () => {
    // The two guarantees above are enforced by the query, not by code in this
    // module, so returning no row proves nothing on its own: a lookup missing
    // `revoked_at is null` would pass every test above while leaving every
    // revoked key on the platform working. Check the query itself.
    result = { data: { id: "k1", tenant_id: TENANT, prefix: "p", scopes: ["broadcast"], last_used_at: null }, error: null };
    const { resolveApiKey, hashKey } = await load();
    await resolveApiKey(req({ authorization: "Bearer mb_live_secret" }), "broadcast");

    expect(calls, "revoked keys would still authenticate").toContainEqual({ fn: "is", args: ["revoked_at", null] });
    // And matched on the hash — never on the key itself, which would mean the
    // plaintext was being compared somewhere it could be logged.
    expect(calls).toContainEqual({ fn: "eq", args: ["key_hash", hashKey("mb_live_secret")] });
    expect(JSON.stringify(calls)).not.toContain("mb_live_secret");
  });

  it("a database failure is 'no', never 'yes'", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    result = { data: null, error: { message: "connection refused" } };
    const { resolveApiKey } = await load();
    expect(await resolveApiKey(req({ authorization: "Bearer mb_live_x" }), "broadcast")).toBeNull();
  });

  it("but a database failure does NOT break the platform's own key", async () => {
    // The reason the env check runs first. If it did not, an outage would stop
    // the company's live integrations for a reason unrelated to the caller.
    vi.spyOn(console, "error").mockImplementation(() => {});
    process.env.BROADCAST_API_KEY = "platform-key";
    result = { data: null, error: { message: "connection refused" } };
    const { resolveApiKey } = await load();
    expect((await resolveApiKey(req({ authorization: "Bearer platform-key" }), "broadcast"))?.tenantId).toBe(COMPANY);
  });

  it("each route family keeps the credential header it already had", async () => {
    // An integration moving to its own key changes the VALUE and nothing else.
    process.env.CRM_API_KEY = "crm-env";
    process.env.OTP_API_SECRET = "otp-env";
    const { resolveApiKey } = await load();
    expect((await resolveApiKey(req({ authorization: "Bearer crm-env" }), "crm"))?.source).toBe("platform-env");
    expect((await resolveApiKey(req({ "x-otp-secret": "otp-env" }), "otp"))?.source).toBe("platform-env");
    // ...and the OTP secret is not a skeleton key for the other families.
    expect(await resolveApiKey(req({ "x-otp-secret": "otp-env" }), "broadcast")).toBeNull();
  });
});

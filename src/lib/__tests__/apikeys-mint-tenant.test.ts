// A key must not be able to be born belonging to the wrong business.
//
// tenant_api_keys.tenant_id DEFAULTS to coalesce(current_tenant(), COMPANY)
// — migration 0093, line 87. current_tenant() reads a claim off the request
// JWT and is NULL on a service-role connection, which is exactly what db()
// is whenever MINDBIRD_TENANT_DB is off. So minting with the switch off
// produced a key stamped as the COMPANY's, silently, and turning enforcement
// on afterwards does not repair the row — it is wrong for ever.
//
// That mattered because the MCP route exempted company keys from its
// isolation gate, so the bad credential was also the one that skipped the
// check. Relying on a column default means the insert is correct only when
// the database happens to know who is asking. Say it explicitly, and refuse
// when it cannot be known.
import { describe, it, expect, vi, beforeEach } from "vitest";

const h = vi.hoisted(() => ({
  tenant: "22222222-2222-2222-2222-222222222222" as string | null,
  inserted: null as Record<string, unknown> | null,
}));

function chain(): Record<string, unknown> {
  const o: Record<string, unknown> = {};
  for (const m of ["from", "select", "eq", "is", "update", "order"]) {
    o[m] = () => o;
  }
  o.insert = (row: Record<string, unknown>) => { h.inserted = row; return o; };
  o.single = async () => ({ data: { id: "k1", tenant_id: h.tenant, prefix: "mb_live_abcd", name: "n", scopes: ["contacts"], created_at: "2026-10-15", created_by: "me" }, error: null });
  o.maybeSingle = async () => ({ data: null, error: null });
  o.then = (res: (v: unknown) => unknown) => Promise.resolve({ data: null, error: null }).then(res);
  return o;
}

vi.mock("../supabase", () => ({ db: () => chain(), serviceDb: () => chain() }));
vi.mock("../tenantstore", () => ({ currentTenantId: () => h.tenant, callerTenantId: () => h.tenant }));

beforeEach(() => { h.tenant = "22222222-2222-2222-2222-222222222222"; h.inserted = null; });

describe("minting names the tenant explicitly", () => {
  it("writes tenant_id rather than trusting the column default", async () => {
    const { mintApiKey } = await import("../apikeys");
    await mintApiKey("agent key", ["contacts"], "admin@x.test");
    expect(h.inserted!.tenant_id).toBe("22222222-2222-2222-2222-222222222222");
  });

  it("REFUSES to mint when the tenant cannot be determined", async () => {
    // This is the condition that used to produce a company-stamped key.
    // Failing loudly is the whole point: a key nobody can trace is worse
    // than an error somebody has to read.
    h.tenant = null;
    const { mintApiKey } = await import("../apikeys");
    await expect(mintApiKey("agent key", ["contacts"], "admin@x.test")).rejects.toThrow(/business|tenant/i);
    expect(h.inserted, "nothing may be inserted").toBe(null);
  });
});

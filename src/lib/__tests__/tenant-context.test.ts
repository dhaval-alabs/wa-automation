// Phase 1 — where tenant identity comes from.
//
// Two entrances, and nothing else: a signed-in session reads it off wa_users,
// and inbound traffic reads it off the channel the webhook resolved. Nothing
// yet USES it to filter a query — that is Phase 2 — so the failure this file
// guards is not a leak but the opposite: tenancy quietly breaking sign-in.
//
// That risk is specific and has already happened once here. getMemberAuthState
// runs on EVERY request, and returning null from it logs the member out. It
// selects named columns, and selecting one the database does not have throws.
// So on any deployment where 0083 has not run, a naive `select(..., tenant_id)`
// signs out the entire team — the same trap `team` fell into at 0073, which is
// why the ladder exists.
import { describe, it, expect, vi, beforeEach } from "vitest";

const h = vi.hoisted(() => ({
  // Columns the fake database admits to having.
  columns: new Set(["role", "active", "token_version", "team", "tenant_id"]),
  row: {} as Record<string, unknown>,
  hardError: null as null | { code: string; message: string },
  asked: [] as string[],
}));

vi.mock("../supabase", () => ({
  db: () => ({
    from: () => ({
      select: (cols: string) => {
        h.asked.push(cols);
        const wanted = cols.split(",").map(c => c.trim());
        const missing = wanted.find(c => !h.columns.has(c));
        const result = h.hardError
          // Deliberately returns a PERFECTLY VALID row alongside the error. With
          // data:null the caller returns null either way, so the test would pass
          // whether or not the error was honoured — proving nothing. Handing it
          // a usable row means only code that actually checks `error` refuses.
          ? { data: Object.fromEntries(wanted.map(c => [c, h.row[c]])), error: h.hardError }
          : missing
            ? { data: null, error: { code: "42703", message: `column ${missing} does not exist` } }
            : { data: Object.fromEntries(wanted.map(c => [c, h.row[c]])), error: null };
        return { eq: () => ({ maybeSingle: async () => result }) };
      },
    }),
  }),
}));

const COMPANY = "00000000-0000-0000-0000-000000000001";
const OTHER = "11111111-1111-1111-1111-111111111111";

beforeEach(() => {
  h.columns = new Set(["role", "active", "token_version", "team", "tenant_id"]);
  h.row = { role: "member", active: true, token_version: 3, team: "sales", tenant_id: OTHER };
  h.hardError = null;
  h.asked = [];
  vi.resetModules();
});

describe("member tenant, and the ladder that must not log anyone out", () => {
  it("reads the tenant off the member's row", async () => {
    const { getMemberAuthState } = await import("../team");
    expect(await getMemberAuthState("a@b.com")).toMatchObject({ role: "member", tenantId: OTHER });
  });

  it("still signs the member in when tenant_id does not exist yet", async () => {
    h.columns.delete("tenant_id");
    const { getMemberAuthState } = await import("../team");
    const state = await getMemberAuthState("a@b.com");
    // The whole point: NOT null. A null here is a portal-wide logout.
    expect(state).not.toBeNull();
    expect(state).toMatchObject({ role: "member", team: "sales", tenantId: COMPANY });
  });

  it("still signs the member in when neither tenant_id nor team exists", async () => {
    h.columns.delete("tenant_id");
    h.columns.delete("team");
    const { getMemberAuthState } = await import("../team");
    expect(await getMemberAuthState("a@b.com")).toMatchObject({ role: "member", team: null, tenantId: COMPANY });
  });

  it("drops one column per rung rather than giving up on the first failure", async () => {
    h.columns.delete("tenant_id");
    const { getMemberAuthState } = await import("../team");
    await getMemberAuthState("a@b.com");
    // Asked for tenant_id, was refused, retried WITHOUT it but still WITH team.
    // A ladder that fell straight to the bare set would silently unscope
    // everyone's team as the price of a missing tenant column.
    expect(h.asked[0]).toContain("tenant_id");
    expect(h.asked[1]).toContain("team");
    expect(h.asked[1]).not.toContain("tenant_id");
  });

  it("a real database failure still fails closed", async () => {
    // Not a missing column — the database is unwell. Guessing "company" here
    // would hand out a session on the strength of an outage.
    h.hardError = { code: "08006", message: "connection failure" };
    const { getMemberAuthState } = await import("../team");
    expect(await getMemberAuthState("a@b.com")).toBeNull();
    expect(h.asked).toHaveLength(1); // stopped, did not walk the ladder
  });

  it("a deactivated member is still refused", async () => {
    h.row.active = false;
    const { getMemberAuthState } = await import("../team");
    expect(await getMemberAuthState("a@b.com")).toBeNull();
  });
});

describe("asTenantId", () => {
  it("falls back to the company for null, empty and non-strings", async () => {
    const { asTenantId, COMPANY_TENANT_ID } = await import("../tenant");
    expect(asTenantId(null)).toBe(COMPANY_TENANT_ID);
    expect(asTenantId(undefined)).toBe(COMPANY_TENANT_ID);
    expect(asTenantId("")).toBe(COMPANY_TENANT_ID);
    expect(asTenantId("   ")).toBe(COMPANY_TENANT_ID);
    expect(asTenantId(42)).toBe(COMPANY_TENANT_ID);
  });

  it("passes a real tenant through untouched", async () => {
    const { asTenantId } = await import("../tenant");
    expect(asTenantId(OTHER)).toBe(OTHER);
  });

  it("the constant matches the id migration 0083 seeds", async () => {
    const { COMPANY_TENANT_ID } = await import("../tenant");
    expect(COMPANY_TENANT_ID).toBe(COMPANY);
  });
});

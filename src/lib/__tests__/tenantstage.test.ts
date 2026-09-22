// Stage 3: removing the guess, not remembering it.
//
// asTenantId() reads a null tenant_id as the company, and says why: every row
// was attributed by 0083, so with one tenant a null genuinely IS the company's.
// Its own comment gives that an expiry date — "the moment a second tenant
// exists that reasoning expires". 0098 makes the column NOT NULL so there is
// no null left to interpret.
//
// The migration refuses to attribute unowned rows while more than one live
// tenant exists, which is correct and is also a terrible surprise mid-deploy.
// So the failure worth testing here is the reporting: does a person find out
// BEFORE they run it, and does the wording change when the answer changes?
import { describe, it, expect, beforeEach, vi } from "vitest";

let rpcResult: { data: unknown; error: unknown } = { data: [], error: null };
let rpcThrows = false;

vi.mock("../supabase", () => ({
  serviceDb: () => ({
    rpc: async () => {
      if (rpcThrows) throw new Error("connection reset");
      return rpcResult;
    },
  }),
  db: () => ({}),
}));

beforeEach(() => {
  rpcResult = { data: [], error: null };
  rpcThrows = false;
});

describe("reading the gaps", () => {
  it("reports nothing when every row names its tenant", async () => {
    const { tenantIdGaps } = await import("../tenantstage");
    expect(await tenantIdGaps()).toEqual({ ok: true, gaps: [] });
  });

  it("names the tables and the counts", async () => {
    rpcResult = { data: [
      { table_name: "wa_conversations", null_rows: 12 },
      { table_name: "contacts", null_rows: 3 },
    ], error: null };
    const { tenantIdGaps } = await import("../tenantstage");
    const r = await tenantIdGaps();
    expect(r).toEqual({ ok: true, gaps: [
      { table: "wa_conversations", rows: 12 },
      { table: "contacts", rows: 3 },
    ] });
  });

  it("tells 'cannot tell' apart from 'nothing to tell'", async () => {
    // The two look identical if an error is swallowed into an empty list, and
    // they mean opposite things: one says the schema is clean, the other says
    // 0098 has not been applied and nobody knows.
    rpcResult = { data: null, error: { message: "function mindbird_tenant_id_gaps does not exist" } };
    const { tenantIdGaps } = await import("../tenantstage");
    expect(await tenantIdGaps()).toEqual({ ok: false, reason: "function mindbird_tenant_id_gaps does not exist" });

    rpcThrows = true;
    expect((await tenantIdGaps()).ok).toBe(false);
  });
});

describe("how it reads on the board", () => {
  it("says the migration is not applied when the report is unavailable", async () => {
    const { stage3Check } = await import("../tenantstage");
    const c = stage3Check({ ok: false, reason: "does not exist" }, 1);
    expect(c.ok).toBe(false);
    expect(c.warn).toBe(true);           // nothing is broken yet
    expect(c.detail).toMatch(/0098/);
  });

  it("is clean when there are no gaps", async () => {
    const { stage3Check } = await import("../tenantstage");
    const c = stage3Check({ ok: true, gaps: [] }, 1);
    expect(c).toMatchObject({ ok: true, warn: false });
  });

  it("with ONE tenant, gaps are a warning and the fix is automatic", async () => {
    const { stage3Check } = await import("../tenantstage");
    const c = stage3Check({ ok: true, gaps: [{ table: "contacts", rows: 4 }] }, 1);
    expect(c.ok).toBe(true);
    expect(c.warn).toBe(true);
    expect(c.detail).toMatch(/4 row/);
    expect(c.detail).toMatch(/before onboarding a second/i);
  });

  it("with SEVERAL tenants, gaps are a failure and the fix is manual", async () => {
    // The state that matters. 0098 will refuse, and somebody needs to know
    // that before a deploy rather than during one — and needs to know that
    // until it is fixed, a null is being read as the company.
    const { stage3Check } = await import("../tenantstage");
    const c = stage3Check({ ok: true, gaps: [{ table: "contacts", rows: 4 }, { table: "wa_conversations", rows: 9 }] }, 3);
    expect(c.ok).toBe(false);
    expect(c.warn).toBe(false);          // not a "keep an eye on it"
    expect(c.detail).toMatch(/13 row/);  // totalled, not listed twice
    expect(c.detail).toMatch(/REFUSE/);
    expect(c.detail).toMatch(/by hand/);
    expect(c.detail).toMatch(/another/); // says what the risk actually is
  });

  it("the same gaps read differently depending on how many tenants are live", async () => {
    // The whole point: the identical database is safe with one business and
    // dangerous with two, and the board has to say so.
    const { stage3Check } = await import("../tenantstage");
    const gaps = { ok: true as const, gaps: [{ table: "contacts", rows: 1 }] };
    expect(stage3Check(gaps, 1).ok).toBe(true);
    expect(stage3Check(gaps, 2).ok).toBe(false);
  });
});

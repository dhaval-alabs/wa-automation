// Deleting a business.
//
// This is the only irreversible operation on the platform, so the failures
// worth driving are not "does it delete". They are:
//
//   • the company tenant being deletable — it owns every number, template and
//     conversation the platform itself runs on
//   • a purge running before the recoverable window has passed
//   • "go dark" not actually stopping sign-in, which would make deletion mean
//     nothing more than switching off the invoices
//   • the login path failing CLOSED and locking out the whole platform
import { describe, it, expect, beforeEach, vi } from "vitest";

const COMPANY = "00000000-0000-0000-0000-000000000001";
const ACME = "22222222-2222-2222-2222-222222222222";

let updateResult: { data: unknown; error: unknown } = { data: [{ id: ACME }], error: null };
let selectResult: { data: unknown; error: unknown } = { data: null, error: null };
let rpcResult: { data: unknown; error: unknown } = { data: [], error: null };
let rpcCalls: { fn: string; args: Record<string, unknown> }[] = [];
let calls: { fn: string; args: unknown[] }[] = [];
let throwOnSelect = false;

function chain() {
  const o: Record<string, unknown> = {};
  for (const m of ["from", "update", "eq", "is", "not", "select"]) {
    o[m] = (...args: unknown[]) => { calls.push({ fn: m, args }); return o; };
  }
  o.maybeSingle = async () => {
    if (throwOnSelect) throw new Error("tenants unreachable");
    return selectResult;
  };
  o.rpc = async (fn: string, args: Record<string, unknown>) => { rpcCalls.push({ fn, args }); return rpcResult; };
  o.then = (res: (v: unknown) => unknown) => Promise.resolve(updateResult).then(res);
  return o;
}
vi.mock("../supabase", () => ({ serviceDb: () => chain(), db: () => chain() }));

// The files are deleted before the rows (mediastore.deleteTenantFiles); its own
// behaviour is tested in storage-retention.test.ts. Here: that it runs, first.
const fileDeletes: string[] = [];
vi.mock("../mediastore", () => ({
  deleteTenantFiles: async (tenantId: string) => { fileDeletes.push(tenantId); return 3; },
}));

// Requesting deletion signs every member out (team.revokeAllSessions).
const revoked: string[] = [];
vi.mock("../team", () => ({ revokeAllSessions: async (tenantId: string) => { revoked.push(tenantId); return 2; } }));

const audits: { actor: string; action: string; tenantId: string | null; detail: Record<string, unknown> }[] = [];
vi.mock("../tenantadmin", () => ({
  recordTenantAudit: async (actor: string, action: string, tenantId: string | null, detail: Record<string, unknown>) => {
    audits.push({ actor, action, tenantId, detail });
  },
}));

beforeEach(() => {
  updateResult = { data: [{ id: ACME }], error: null };
  selectResult = { data: null, error: null };
  rpcResult = { data: [], error: null };
  rpcCalls = []; calls = []; audits.length = 0; fileDeletes.length = 0; revoked.length = 0; throwOnSelect = false;
});

const t = (deletedAt: string | null, purgeAfter: string | null) => ({ id: ACME, deletedAt, purgeAfter });

describe("what state a tenant is in", () => {
  it("live when nothing has been asked", async () => {
    const { deletionState, signInAllowed } = await import("../tenantdelete");
    expect(deletionState(t(null, null))).toBe("live");
    expect(signInAllowed(t(null, null))).toBe(true);
  });

  it("dark while inside the window", async () => {
    const { deletionState, signInAllowed } = await import("../tenantdelete");
    const future = new Date(Date.now() + 10 * 86_400_000).toISOString();
    expect(deletionState(t("2026-09-01T00:00:00Z", future))).toBe("dark");
    // The point of "dark": the workspace stops, it does not merely stop billing.
    expect(signInAllowed(t("2026-09-01T00:00:00Z", future))).toBe(false);
  });

  it("due once the window has passed — but due is not purged", async () => {
    const { deletionState } = await import("../tenantdelete");
    const past = new Date(Date.now() - 1000).toISOString();
    expect(deletionState(t("2026-08-01T00:00:00Z", past))).toBe("due");
  });

  it("purged once the window is cleared, which is the SQL function's last act", async () => {
    const { deletionState, signInAllowed } = await import("../tenantdelete");
    expect(deletionState(t("2026-08-01T00:00:00Z", null))).toBe("purged");
    expect(signInAllowed(t("2026-08-01T00:00:00Z", null))).toBe(false);
  });
});

describe("the company can never be deleted", () => {
  it("refuses a deletion request", async () => {
    // It owns every number, template and conversation the platform runs on,
    // and 0083 gave every pre-tenancy row to it.
    const { requestDeletion } = await import("../tenantdelete");
    await expect(requestDeletion(COMPANY, "owner@x.com", "oops")).rejects.toThrow(/cannot be deleted/i);
    expect(calls).toHaveLength(0);   // never even reached the database
  });

  it("refuses a purge, forced or not", async () => {
    const { purgeTenant } = await import("../tenantdelete");
    await expect(purgeTenant(COMPANY, "owner@x.com")).rejects.toThrow(/cannot be deleted/i);
    await expect(purgeTenant(COMPANY, "owner@x.com", true)).rejects.toThrow(/cannot be deleted/i);
    expect(rpcCalls).toHaveLength(0);
  });
});

describe("stage 1 — going dark", () => {
  it("sets the window and cancels the tenant, destroying nothing", async () => {
    const { requestDeletion, DELETION_WINDOW_DAYS } = await import("../tenantdelete");
    const { purgeAfter } = await requestDeletion(ACME, "owner@x.com", "customer asked");

    const patch = calls.find(c => c.fn === "update")?.args[0] as Record<string, unknown>;
    expect(patch.status).toBe("cancelled");
    expect(patch.deleted_at).toBeTruthy();
    expect(patch.purge_after).toBeTruthy();
    // No rows are touched anywhere else — this is a single update on `tenants`.
    expect(calls.filter(c => c.fn === "from").map(c => c.args[0])).toEqual(["tenants"]);

    const days = (new Date(purgeAfter).getTime() - Date.now()) / 86_400_000;
    expect(Math.round(days)).toBe(DELETION_WINDOW_DAYS);
    // Everyone already signed in is signed out now, not in up to 7 days.
    expect(revoked).toEqual([ACME]);
  });

  it("asking twice does not restart the clock", async () => {
    // The update is conditional on deleted_at being null, so a second request
    // matches no rows rather than pushing the purge date out.
    const { requestDeletion } = await import("../tenantdelete");
    await requestDeletion(ACME, "owner@x.com", "x");
    expect(calls).toContainEqual({ fn: "is", args: ["deleted_at", null] });

    updateResult = { data: [], error: null };
    await expect(requestDeletion(ACME, "owner@x.com", "again")).rejects.toThrow(/already marked/i);
  });

  it("records who asked and why", async () => {
    const { requestDeletion } = await import("../tenantdelete");
    await requestDeletion(ACME, "owner@x.com", "customer asked");
    expect(audits[0]).toMatchObject({
      actor: "owner@x.com", action: "tenant.deletion.request", tenantId: ACME,
    });
    expect(audits[0].detail.reason).toBe("customer asked");
  });

  it("can be undone — the whole reason the window exists", async () => {
    const { cancelDeletion } = await import("../tenantdelete");
    await cancelDeletion(ACME, "owner@x.com");
    const patch = calls.find(c => c.fn === "update")?.args[0] as Record<string, unknown>;
    expect(patch).toMatchObject({ deleted_at: null, purge_after: null, status: "active" });
    expect(audits[0].action).toBe("tenant.deletion.cancel");
  });

  it("refuses to undo something that was never asked for", async () => {
    updateResult = { data: [], error: null };
    const { cancelDeletion } = await import("../tenantdelete");
    await expect(cancelDeletion(ACME, "owner@x.com")).rejects.toThrow(/not awaiting deletion/i);
  });
});

describe("stage 2 — the purge", () => {
  // A marked, due tenant: what every purge test below starts from. purgeTenant
  // now reads this BEFORE deleting anything (second-business-storage.test.ts
  // drives the refusals).
  beforeEach(() => {
    selectResult = { data: { id: ACME, deleted_at: "2026-08-01T00:00:00Z", purge_after: new Date(Date.now() - 1000).toISOString() }, error: null };
  });

  it("reports what it actually destroyed, and audits that", async () => {
    // Not an assumption that it worked: the counts come back from the database
    // and go into the audit entry, which is the record that outlives the
    // business it describes.
    rpcResult = { data: [
      { table_name: "wa_conversations", rows_deleted: 2481 },
      { table_name: "wa_contacts", rows_deleted: 190 },
    ], error: null };
    const { purgeTenant } = await import("../tenantdelete");
    const report = await purgeTenant(ACME, "owner@x.com");

    expect(report.totalRows).toBe(2671);
    expect(report.tables).toHaveLength(2);
    expect(audits[0].action).toBe("tenant.deletion.purge");
    expect(audits[0].detail.totalRows).toBe(2671);
    expect(audits[0].detail.filesDeleted).toBe(3);
    expect(fileDeletes).toEqual([ACME]);
  });

  it("passes force through to SQL as well as applying it first", async () => {
    // The waiting period is enforced in SQL, where it cannot be bypassed by a
    // caller being wrong. This function applies the same rules first (files go
    // before the RPC), and still hands force to SQL unchanged.
    const { purgeTenant } = await import("../tenantdelete");
    await purgeTenant(ACME, "owner@x.com");
    expect(rpcCalls[0]).toEqual({ fn: "mindbird_purge_tenant", args: { p_tenant: ACME, p_force: false } });

    rpcCalls = [];
    await purgeTenant(ACME, "owner@x.com", true);
    expect(rpcCalls[0].args.p_force).toBe(true);
  });

  it("surfaces the database's refusal instead of swallowing it", async () => {
    rpcResult = { data: null, error: { message: "tenant … is not due for purge until 2026-10-22" } };
    const { purgeTenant } = await import("../tenantdelete");
    await expect(purgeTenant(ACME, "owner@x.com")).rejects.toThrow(/not due for purge/);
    expect(audits).toHaveLength(0);   // nothing happened, so nothing is claimed
  });
});

describe("sign-in", () => {
  it("is never blocked for the company or for a tenantless session", async () => {
    const { signInBlockedReason } = await import("../tenantdelete");
    expect(await signInBlockedReason(COMPANY)).toBeNull();
    expect(await signInBlockedReason(null)).toBeNull();
  });

  it("is blocked for a dark workspace, and says so without alarming", async () => {
    selectResult = { data: { deleted_at: "2026-09-01T00:00:00Z", purge_after: new Date(Date.now() + 86_400_000).toISOString() }, error: null };
    const { signInBlockedReason } = await import("../tenantdelete");
    expect(await signInBlockedReason(ACME)).toMatch(/scheduled for deletion/i);
  });

  it("is blocked for a purged workspace", async () => {
    selectResult = { data: { deleted_at: "2026-08-01T00:00:00Z", purge_after: null }, error: null };
    const { signInBlockedReason } = await import("../tenantdelete");
    expect(await signInBlockedReason(ACME)).toMatch(/has been deleted/i);
  });

  it("allows a live workspace through", async () => {
    selectResult = { data: { deleted_at: null, purge_after: null }, error: null };
    const { signInBlockedReason } = await import("../tenantdelete");
    expect(await signInBlockedReason(ACME)).toBeNull();
  });

  it("fails OPEN when the register cannot be read", async () => {
    // This runs on the login path of every member of every business. Failing
    // closed would turn an unreachable tenants table into a platform-wide
    // lockout; failing open means a deleted tenant's team can sign in during
    // an outage, which is the smaller of the two.
    throwOnSelect = true;
    const { signInBlockedReason } = await import("../tenantdelete");
    expect(await signInBlockedReason(ACME)).toBeNull();

    throwOnSelect = false;
    selectResult = { data: null, error: { message: "relation does not exist" } };
    expect(await signInBlockedReason(ACME)).toBeNull();
  });
});

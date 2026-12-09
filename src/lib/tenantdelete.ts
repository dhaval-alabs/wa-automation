// Offboarding a business.
//
// tenantadmin.ts could create a tenant and update one. There was no way to
// remove one, so a customer who left stayed in the database forever — they
// could not exercise a deletion right under the DPDP Act or the GDPR, Mindbird
// could not answer Meta's data-handling questions honestly, and their
// conversations sat in a live system nobody was paying for.
//
// ── Two stages, and the gap between them is the point ───────────────────────
//
//   REQUEST  deleted_at is set, the tenant is cancelled, and the workspace
//            goes dark: scheduled sending stops (tenantMaySend already refuses
//            'cancelled') and sign-in stops. Not one row is destroyed, so this
//            is undone with a single update.
//
//   PURGE    every row belonging to the tenant is deleted and the tenants row
//            is kept as an anonymised tombstone.
//
// A delete button that immediately destroys a business's history is one
// misclick from an unrecoverable incident, and the person clicking it is
// usually acting on an email from somebody who might change their mind.
//
// ── The purge never happens on its own ──────────────────────────────────────
//
// Nothing here runs on a timer and nothing in the cron calls purgeTenant. The
// window makes a tenant ELIGIBLE; a person still decides. A scheduled job that
// destroys customer data while nobody is watching fails for the first time in
// production, on data that cannot be recovered.
//
// That is also why the heavy lifting is in SQL (0096): the function refuses to
// purge the company tenant at all, refuses a tenant that was never marked, and
// refuses one still inside its window unless forced. Those guards hold even if
// a caller here is wrong, which is the only kind of guard worth having in
// front of an irreversible delete.

import { deleteTenantFiles } from "./mediastore";
import { deleteTenantArchive } from "./messagearchive";
import { serviceDb } from "./supabase";
import { recordTenantAudit } from "./tenantadmin";
import { revokeAllSessions } from "./team";
import { COMPANY_TENANT_ID, ownerTenantId, type Tenant } from "./tenant";

/** How long a business stays recoverable after asking to be deleted. */
export const DELETION_WINDOW_DAYS = 30;

export interface Deletion {
  deletedAt: string | null;
  purgeAfter: string | null;
}

export type DeletionState =
  | "live"       // normal
  | "dark"       // deletion requested, inside the window, fully recoverable
  | "due"        // the window has passed; eligible for purge, still not purged
  | "purged";    // the data is gone; a tombstone remains

/**
 * What state is this tenant in?
 *
 * Pure, so all four states can be tested without a database, and so the owner
 * board and the purge sweep cannot disagree about what "due" means.
 *
 * `purged` is inferred from deleted_at set with no purge_after: the SQL
 * function clears purge_after as its last act, which makes "has been purged"
 * a fact about the row rather than a second flag that could contradict it.
 */
export function deletionState(t: Pick<Tenant, "id"> & Deletion, now = Date.now()): DeletionState {
  if (!t.deletedAt) return "live";
  if (!t.purgeAfter) return "purged";
  const due = new Date(t.purgeAfter).getTime();
  return Number.isFinite(due) && due <= now ? "due" : "dark";
}

/** May this tenant's people sign in? */
export function signInAllowed(t: Pick<Tenant, "id"> & Deletion): boolean {
  return deletionState(t) === "live";
}

function guardCompany(tenantId: string): void {
  // Repeated here as well as in SQL. The database guard is the one that cannot
  // be bypassed; this one exists so the mistake is caught with a sentence a
  // person can act on rather than a Postgres exception surfacing as a 500.
  if (tenantId === COMPANY_TENANT_ID) {
    throw new Error("The company tenant operates the platform and cannot be deleted.");
  }
  // The business the owner works in (OWNER_TENANT_ID): deleting it would sign
  // the owner out of their own console's workspace.
  if (tenantId === ownerTenantId()) {
    throw new Error("This is the business the platform owner works in, so it cannot be deleted.");
  }
}

/**
 * Stage 1. Go dark, destroy nothing.
 *
 * Returns the date after which a purge becomes possible, which is what the
 * person doing this needs to be told.
 */
export async function requestDeletion(tenantId: string, actor: string, reason: string): Promise<{ purgeAfter: string }> {
  guardCompany(tenantId);
  const now = new Date();
  const purgeAfter = new Date(now.getTime() + DELETION_WINDOW_DAYS * 86_400_000).toISOString();

  const { data, error } = await serviceDb()
    .from("tenants")
    .update({ deleted_at: now.toISOString(), purge_after: purgeAfter, status: "cancelled" })
    .eq("id", tenantId)
    .is("deleted_at", null)     // asking twice must not restart the clock
    .select("id, name, status");

  if (error) throw new Error(`Could not mark the tenant for deletion: ${error.message}`);
  if (!((data as unknown[]) ?? []).length) {
    throw new Error("That business is already marked for deletion, or does not exist.");
  }

  await recordTenantAudit(actor, "tenant.deletion.request", tenantId, {
    reason: reason || "(none given)",
    purgeAfter,
    windowDays: DELETION_WINDOW_DAYS,
  });
  // Everyone already signed in is signed out now, not when their 7-day session
  // runs out. Logged rather than thrown: the deletion is recorded and asking
  // again is refused ("already marked"), and sign-in itself refuses a deleted
  // workspace (team.ts getMemberAuthState) — this ends the sessions sooner.
  await revokeAllSessions(tenantId).catch(e =>
    console.error(JSON.stringify({ tag: "tenant_deletion_revoke_failed", tenantId, error: e instanceof Error ? e.message : String(e) })));
  return { purgeAfter };
}

/**
 * Stage 1, undone. The whole reason the window exists.
 *
 * Restores the tenant to 'active' rather than to whatever it was before, and
 * the audit entry records that. Storing the previous status to put back would
 * be a second piece of state that can go stale against the first, for a case
 * where a person is already watching.
 */
export async function cancelDeletion(tenantId: string, actor: string): Promise<void> {
  const { data, error } = await serviceDb()
    .from("tenants")
    .update({ deleted_at: null, purge_after: null, status: "active" })
    .eq("id", tenantId)
    .not("deleted_at", "is", null)
    .not("purge_after", "is", null)   // a purged tenant has nothing to restore
    .select("id");

  if (error) throw new Error(`Could not cancel the deletion: ${error.message}`);
  if (!((data as unknown[]) ?? []).length) {
    throw new Error("That business is not awaiting deletion — nothing to cancel.");
  }
  await recordTenantAudit(actor, "tenant.deletion.cancel", tenantId, { restoredStatus: "active" });
}

/**
 * Why this person cannot sign in, or null if they can.
 *
 * Deletion has to stop sign-in, not just sending. A dark workspace whose team
 * can still log in and work is not deleted in any sense a customer or a
 * regulator would recognise — it is a workspace with the invoices switched off.
 *
 * Degrades OPEN on any failure, and that is deliberate: this runs on the login
 * path of every member of every business. A tenants table that is unreachable,
 * or a deployment that is a migration behind, must not lock out the entire
 * platform. The cost of failing open is that a deleted tenant's team can sign
 * in during an outage; the cost of failing closed is that nobody can.
 */
export async function signInBlockedReason(tenantId: string | null | undefined): Promise<string | null> {
  if (!tenantId || tenantId === COMPANY_TENANT_ID) return null;
  try {
    const { data, error } = await serviceDb()
      .from("tenants").select("deleted_at, purge_after").eq("id", tenantId).maybeSingle();
    if (error || !data) return null;
    const row = data as { deleted_at: string | null; purge_after: string | null };
    const state = deletionState(
      { id: tenantId, deletedAt: row.deleted_at, purgeAfter: row.purge_after },
    );
    if (state === "live") return null;
    if (state === "purged") return "This workspace has been deleted.";
    return "This workspace is scheduled for deletion. Contact support if this is a mistake.";
  } catch {
    return null;
  }
}

/**
 * May this tenant be purged now? Throws with a sentence the owner can act on
 * when not. Mirrors mindbird_purge_tenant (0096) exactly:
 *
 *   - never the company
 *   - the tenant must exist
 *   - deleted_at must be set (stage 1 is not optional, even with force)
 *   - unless forced, purge_after must be set and in the past
 *
 * Fails CLOSED: a tenants row that cannot be read is a refusal, never a purge.
 * (The opposite of signInBlockedReason, and for the opposite reason: this is
 * the irreversible path.)
 */
export async function assertPurgeAllowed(tenantId: string, force: boolean, now = Date.now()): Promise<void> {
  guardCompany(tenantId);
  let row: { deleted_at: string | null; purge_after: string | null } | null = null;
  try {
    const { data, error } = await serviceDb()
      .from("tenants").select("id, deleted_at, purge_after").eq("id", tenantId).maybeSingle();
    if (error) throw new Error(error.message);
    row = (data as { deleted_at: string | null; purge_after: string | null } | null) ?? null;
  } catch (e) {
    throw new Error(`Could not check the business before purging, so nothing was deleted: ${e instanceof Error ? e.message : String(e)}`);
  }
  if (!row) throw new Error(`no such tenant: ${tenantId}`);
  if (!row.deleted_at) throw new Error(`tenant ${tenantId} is not marked for deletion`);
  if (!force) {
    const due = row.purge_after ? new Date(row.purge_after).getTime() : NaN;
    if (!Number.isFinite(due) || due > now) {
      throw new Error(`tenant ${tenantId} is not due for purge until ${row.purge_after ?? "(not scheduled)"}`);
    }
  }
}

export interface PurgeReport {
  tables: { table: string; rows: number }[];
  totalRows: number;
}

/**
 * Stage 2. Irreversible.
 *
 * `force` skips the waiting period and nothing else — it cannot purge the
 * company, and it cannot purge a tenant that was never marked. It exists for
 * the case where a customer asks for immediate deletion, which they are
 * entitled to do.
 */
export async function purgeTenant(tenantId: string, actor: string, force = false): Promise<PurgeReport> {
  guardCompany(tenantId);

  // The SQL function's rules, checked BEFORE anything is destroyed. Files, the
  // archive and the backups are deleted ahead of the RPC, so leaving these
  // checks to the RPC alone meant a premature purge wiped a live business's
  // files and only THEN was refused. The SQL guard stays as the backstop.
  await assertPurgeAllowed(tenantId, force);

  // Files first: older ones are only findable through the rows about to go.
  // A storage error stops the purge here, so it can be retried intact.
  const filesDeleted = await deleteTenantFiles(tenantId);
  // Archived messages (R2 archive bucket) go too, before the index rows do.
  await deleteTenantArchive(tenantId);

  const { data, error } = await serviceDb().rpc("mindbird_purge_tenant", {
    p_tenant: tenantId,
    p_force: force,
  });
  if (error) throw new Error(error.message);

  const rows = (data as { table_name: string; rows_deleted: number }[] | null) ?? [];
  const report: PurgeReport = {
    tables: rows.map(r => ({ table: r.table_name, rows: Number(r.rows_deleted) || 0 })),
    totalRows: rows.reduce((n, r) => n + (Number(r.rows_deleted) || 0), 0),
  };

  // Audited AFTER the fact and with the real counts, because what was actually
  // destroyed is the thing anybody will ever want to know. tenant_audit is
  // excluded from the purge for exactly this reason — the record has to
  // outlive the business it describes.
  await recordTenantAudit(actor, "tenant.deletion.purge", tenantId, {
    forced: force,
    totalRows: report.totalRows,
    tables: report.tables,
    filesDeleted,
  });
  return report;
}

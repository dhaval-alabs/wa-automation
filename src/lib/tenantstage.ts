// Can stage 3 be applied, and has it been?
//
// 0098 makes tenant_id NOT NULL on every tenant-scoped table, which removes the
// guess in asTenantId(): with no null there is nothing to interpret, so a row
// of unknown ownership stops being possible rather than being handled.
//
// It refuses to run while more than one live tenant exists AND unowned rows
// remain, because attributing them to the company is correct with one tenant
// and a coin toss with two — and the losing outcome is one business's rows
// filed under another's.
//
// That refusal is the right behaviour and a terrible surprise. Finding out
// that a migration will not apply should not require running it in production,
// so the report it uses is a permanent function and this is the screen-facing
// half of it.

import { serviceDb } from "./supabase";

export interface TenantIdGap {
  table: string;
  rows: number;
}

export type GapReport =
  | { ok: true; gaps: TenantIdGap[] }
  // The function does not exist yet, or could not be read. Distinguished from
  // "no gaps", because they mean opposite things and look identical otherwise.
  | { ok: false; reason: string };

/**
 * Tables that still hold rows belonging to nobody.
 *
 * Empty means stage 3 will apply cleanly. Non-empty means it will apply
 * cleanly only while there is one live tenant.
 */
export async function tenantIdGaps(): Promise<GapReport> {
  try {
    const { data, error } = await serviceDb().rpc("mindbird_tenant_id_gaps");
    if (error) return { ok: false, reason: error.message };
    const rows = (data as { table_name: string; null_rows: number }[] | null) ?? [];
    return { ok: true, gaps: rows.map(r => ({ table: r.table_name, rows: Number(r.null_rows) || 0 })) };
  } catch (e) {
    return { ok: false, reason: e instanceof Error ? e.message : String(e) };
  }
}

/**
 * How stage 3 should read on the owner's Health board.
 *
 * Pure, and separate from the query, so every state can be tested without a
 * database. The four states are not symmetric:
 *
 *   report unavailable      → 0098 is not applied. Nothing is wrong yet.
 *   no gaps                 → done, or ready. Either way, safe.
 *   gaps + one live tenant  → 0098 will attribute them to the company and
 *                             proceed. Worth knowing the number first.
 *   gaps + several tenants  → 0098 will REFUSE. Somebody has to attribute them
 *                             by hand, and they should hear that now rather
 *                             than during a deploy.
 */
export function stage3Check(report: GapReport, liveTenants: number): { ok: boolean; warn: boolean; detail: string } {
  if (!report.ok) {
    return {
      ok: false, warn: true,
      detail: `Cannot tell whether rows are unattributed — ${report.reason}. Apply 0098_tenant_id_not_null.sql; until then tenant_id is still nullable and a null is read as the company.`,
    };
  }
  if (report.gaps.length === 0) {
    return { ok: true, warn: false, detail: "Every row names its tenant. tenant_id can be NOT NULL." };
  }
  const total = report.gaps.reduce((n, g) => n + g.rows, 0);
  const named = report.gaps.map(g => `${g.table} (${g.rows})`).join(", ");
  if (liveTenants <= 1) {
    return {
      ok: true, warn: true,
      detail: `${total} row(s) belong to nobody, in ${named}. With one tenant they are the company's, and 0098 will attribute them. Apply it before onboarding a second business.`,
    };
  }
  return {
    ok: false, warn: false,
    detail: `${total} row(s) belong to nobody, in ${named}, and ${liveTenants} businesses are live. 0098 will REFUSE rather than guess — attribute them by hand first. Until then a null is read as the company, which may show one business another's data.`,
  };
}

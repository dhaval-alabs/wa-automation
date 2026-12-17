// What the CRM says about a person, for deciding who the AI answers.
//
// The decision runs on every message the AI might answer, and LeadSquared rate
// limits its API (a burst of 56 notes hit the limit on 9 Dec 2026). So the
// answer is saved per business and number (wa_crm_lookups, 0138) and reused for
// a few hours. Only the fields the rules read are saved, plus the record id,
// stage and owner that a hand-off task needs — never the whole lead.
//
// Three outcomes matter and are kept apart:
//   · the CRM answered (with records, or with none: "no record" is an answer);
//   · the CRM could not be asked or refused — "unknown". An older good copy
//     still answers for up to CRM_STALE_OK_MS; past that the caller gets
//     ok:false and every rule that needs the CRM is skipped (aiaudience.ts);
//   · no business in context, or not a phone number (an Instagram id) — also
//     unknown, without asking anyone.
//
// Before 0138 is applied the table does not exist: every cache read and write
// fails quietly and each decision asks LeadSquared live. Slower, still right.

import { db } from "./supabase";
import { aiTenantId } from "./ai-tenant";
import { crmLeadsByPhone, lsqConfigured, plausiblePhone } from "./leadsquared";
import type { CrmView } from "./aiaudience";

export const CRM_FRESH_MS = 6 * 3_600_000;        // a saved copy younger than this is used as it is
export const CRM_RETRY_MS = 10 * 60_000;          // after a failed lookup, wait this long before asking again
export const CRM_STALE_OK_MS = 7 * 86_400_000;    // an older good copy still answers while the CRM is unreachable

export interface CrmCacheRow {
  leads: Record<string, string>[];
  fields: string[];
  ok: boolean;
  checkedAt: number;
  failedAt: number | null;
}

const covers = (row: CrmCacheRow, fields: readonly string[]) => fields.every(f => row.fields.includes(f));

/** Use the saved copy, ask the CRM, or hold off after a recent failure. */
export function cachePlan(row: CrmCacheRow | null, fields: readonly string[], now: number): "use" | "ask" | "wait" {
  if (!row) return "ask";
  const failedRecently = row.failedAt != null && row.failedAt > row.checkedAt && now - row.failedAt < CRM_RETRY_MS;
  if (row.ok && covers(row, fields) && now - row.checkedAt < CRM_FRESH_MS && !(row.failedAt != null && row.failedAt > row.checkedAt)) return "use";
  return failedRecently ? "wait" : "ask";
}

/** An older copy that can still answer while the CRM is unreachable, or null. */
export function usableCopy(row: CrmCacheRow | null, fields: readonly string[], now: number): CrmView | null {
  if (!row || !row.ok || !covers(row, fields) || now - row.checkedAt > CRM_STALE_OK_MS) return null;
  return { ok: true, leads: row.leads };
}

export interface CrmLookup extends CrmView {
  source: "saved" | "live" | "saved-older" | "none";
  why?: "no_business" | "no_phone" | "no_crm" | "unreachable";
}

const last10 = (p: string) => (p || "").replace(/\D/g, "").slice(-10);

function mapRow(r: Record<string, unknown>): CrmCacheRow {
  const t = (v: unknown) => (v ? new Date(String(v)).getTime() : NaN);
  const failed = t(r.failed_at);
  return {
    leads: Array.isArray(r.leads) ? (r.leads as Record<string, string>[]) : [],
    fields: Array.isArray(r.fields) ? (r.fields as string[]) : [],
    ok: r.ok === true,
    checkedAt: t(r.checked_at) || 0,
    failedAt: Number.isFinite(failed) ? failed : null,
  };
}

async function readRow(tenantId: string, phone10: string): Promise<CrmCacheRow | null> {
  try {
    const { data, error } = await db().from("wa_crm_lookups")
      .select("leads,fields,ok,checked_at,failed_at").eq("tenant_id", tenantId).eq("phone10", phone10).maybeSingle();
    return error || !data ? null : mapRow(data as Record<string, unknown>);
  } catch { return null; }
}

async function writeRow(row: Record<string, unknown>): Promise<void> {
  try { await db().from("wa_crm_lookups").upsert(row, { onConflict: "tenant_id,phone10" }); }
  catch { /* the saved copy is an optimisation; the decision already has its answer */ }
}

/**
 * What the CRM says about `phone`, holding `fields`. `fresh` skips the saved
 * copy (the "check a number" tool), but still saves what it learns.
 */
export async function crmViewFor(phone: string, fields: readonly string[], opts: { fresh?: boolean; now?: number } = {}): Promise<CrmLookup> {
  const now = opts.now ?? Date.now();
  const tenantId = aiTenantId();
  if (!tenantId) return { ok: false, leads: [], source: "none", why: "no_business" };
  if (!plausiblePhone(phone)) return { ok: false, leads: [], source: "none", why: "no_phone" };
  if (!(await lsqConfigured())) return { ok: false, leads: [], source: "none", why: "no_crm" };
  const phone10 = last10(phone);
  const want = [...new Set(fields)].sort();

  const row = await readRow(tenantId, phone10);
  const plan = opts.fresh ? "ask" : cachePlan(row, want, now);
  if (plan === "use" && row) return { ok: true, leads: row.leads, source: "saved" };
  if (plan === "wait") {
    const older = usableCopy(row, want, now);
    return older ? { ...older, source: "saved-older" } : { ok: false, leads: [], source: "none", why: "unreachable" };
  }

  const live = await crmLeadsByPhone(phone, want);
  if (live.reached) {
    await writeRow({ tenant_id: tenantId, phone10, leads: live.leads, fields: want, ok: true, checked_at: new Date(now).toISOString(), failed_at: null });
    return { ok: true, leads: live.leads, source: "live" };
  }
  await writeRow({ tenant_id: tenantId, phone10, failed_at: new Date(now).toISOString() });
  const older = usableCopy(row, want, now);
  return older ? { ...older, source: "saved-older" } : { ok: false, leads: [], source: "none", why: "unreachable" };
}

/**
 * Whether the database has what CRM rules rely on (0138): the saved-copy table
 * and the "already decided" column. Without them every decision would ask the
 * CRM live, and the every-minute backstop would ask again for each waiting
 * chat — so CRM rules are refused until they exist (aiaudience route).
 */
export async function crmLookupsReady(): Promise<boolean> {
  try {
    const [a, b] = await Promise.all([
      db().from("wa_crm_lookups").select("phone10").limit(1),
      db().from("wa_conversations").select("ai_audience_skip_at,last_ai_reply_at").limit(1),
    ]);
    return !a.error && !b.error;
  } catch { return false; }
}

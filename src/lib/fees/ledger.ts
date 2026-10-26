// The installment ledger: what each workspace's students owe, kept in step
// with the sheet the team maintains.
//
// The sheet decides WHO is being chased and for HOW MUCH; payments decide what
// is PAID (design, "Decided on review"). So an import adds new rows, corrects
// changed ones, and stops chasing a row the team removed — but never un-pays
// anyone: a paid student must not be reminded again.
//
// Every function takes the workspace explicitly and every query filters on
// it. Fee code never relies on the ambient tenant context, which does not
// exist while tenant isolation is switched off.
import { randomBytes } from "node:crypto";
import { db } from "../supabase";
import { pageAll } from "../pagedselect";
import type { FeeRowInput } from "./rows";

export type InstallmentStatus = "unpaid" | "partially_paid" | "paid" | "removed";

export type Installment = {
  id: string;
  tenantId: string;
  externalId: string;
  studentName: string;
  phone: string;
  email: string | null;
  dueDate: string;
  amountDuePaise: number;
  amountPaidPaise: number;
  status: InstallmentStatus;
  payCode: string;
  flag: string | null;
  lastPaidAt: string | null;
  lastReminderAt: string | null;
};

export type ImportAction =
  | { kind: "insert"; row: FeeRowInput }
  | { kind: "update"; id: string; row: FeeRowInput; amountChanged: boolean }
  | { kind: "remove"; id: string }
  | { kind: "keep"; id: string };

export const AMOUNT_CHANGED_FLAG = "amount changed after part-payment";

export function statusFor(amountDuePaise: number, amountPaidPaise: number, removed: boolean): InstallmentStatus {
  if (amountPaidPaise >= amountDuePaise) return "paid";
  if (removed) return "removed";
  return amountPaidPaise > 0 ? "partially_paid" : "unpaid";
}

export function planImport(existing: Installment[], incoming: FeeRowInput[]): ImportAction[] {
  const byExternal = new Map(incoming.map(r => [r.externalId, r]));
  const actions: ImportAction[] = [];
  for (const e of existing) {
    const row = byExternal.get(e.externalId);
    if (!row) {
      // Gone from the sheet. Stop chasing it — unless it is already paid or
      // already removed, when there is nothing to change.
      actions.push(e.status === "paid" || e.status === "removed" ? { kind: "keep", id: e.id } : { kind: "remove", id: e.id });
      continue;
    }
    byExternal.delete(e.externalId);
    const amountChanged = row.amountDuePaise !== e.amountDuePaise;
    const same = !amountChanged && row.studentName === e.studentName && row.phone === e.phone
      && row.email === e.email && row.dueDate === e.dueDate;
    actions.push(same && e.status !== "removed" ? { kind: "keep", id: e.id } : { kind: "update", id: e.id, row, amountChanged });
  }
  for (const row of byExternal.values()) actions.push({ kind: "insert", row });
  return actions;
}

/** 16 url-safe characters from 12 random bytes: the /pay/<code> path. */
function newPayCode(): string {
  return randomBytes(12).toString("base64url");
}

function mapInstallment(r: Record<string, unknown>): Installment {
  return {
    id: String(r.id),
    tenantId: String(r.tenant_id),
    externalId: String(r.external_id),
    studentName: String(r.student_name ?? ""),
    phone: String(r.phone ?? ""),
    email: (r.email as string | null) ?? null,
    dueDate: String(r.due_date ?? ""),
    amountDuePaise: Number(r.amount_due_paise),
    amountPaidPaise: Number(r.amount_paid_paise ?? 0),
    status: r.status as InstallmentStatus,
    payCode: String(r.pay_code),
    flag: (r.flag as string | null) ?? null,
    lastPaidAt: (r.last_paid_at as string | null) ?? null,
    lastReminderAt: (r.last_reminder_at as string | null) ?? null,
  };
}

export async function listInstallments(tenantId: string): Promise<Installment[]> {
  const rows = await pageAll<Record<string, unknown>>(
    () => db().from("fee_installments").select("*").eq("tenant_id", tenantId).order("id"),
    { label: "fee_installments" },
  );
  return rows.map(mapInstallment);
}

export async function getInstallment(tenantId: string, id: string): Promise<Installment | null> {
  const { data, error } = await db().from("fee_installments").select("*").eq("tenant_id", tenantId).eq("id", id).maybeSingle();
  if (error) throw error;
  return data ? mapInstallment(data as Record<string, unknown>) : null;
}

/**
 * Bring the workspace's installments in line with the sheet.
 *
 * `protect` names Installment IDs whose rows are in the sheet but could not be
 * read (a typo in the amount, a bad phone). Those are reported to the team and
 * left exactly as they were — never treated as "removed from the sheet", which
 * would quietly stop chasing a student because of a typo.
 */
export async function applyImport(
  tenantId: string,
  incoming: FeeRowInput[],
  opts: { protect?: string[] } = {},
): Promise<{ inserted: number; updated: number; removed: number; amountChanged: string[] }> {
  const existing = await listInstallments(tenantId);
  const protectedIds = new Set(opts.protect ?? []);
  const byId = new Map(existing.map(e => [e.id, e]));
  const plan = planImport(existing, incoming)
    .filter(a => !(a.kind === "remove" && protectedIds.has(byId.get(a.id)!.externalId)));
  const now = new Date().toISOString();
  const out = { inserted: 0, updated: 0, removed: 0, amountChanged: [] as string[] };

  const inserts = plan.flatMap(a => (a.kind === "insert" ? [a.row] : []));
  for (let i = 0; i < inserts.length; i += 500) {
    const chunk = inserts.slice(i, i + 500).map(r => ({
      tenant_id: tenantId, external_id: r.externalId, student_name: r.studentName, phone: r.phone, email: r.email,
      due_date: r.dueDate, amount_due_paise: r.amountDuePaise, amount_paid_paise: 0, status: "unpaid", pay_code: newPayCode(),
    }));
    const { error } = await db().from("fee_installments").insert(chunk);
    if (error) throw error;
    out.inserted += chunk.length;
  }

  for (const a of plan) {
    if (a.kind === "update") {
      const e = byId.get(a.id)!;
      const patch: Record<string, unknown> = {
        student_name: a.row.studentName, phone: a.row.phone, email: a.row.email, due_date: a.row.dueDate,
        amount_due_paise: a.row.amountDuePaise,
        status: statusFor(a.row.amountDuePaise, e.amountPaidPaise, false),
        updated_at: now,
      };
      // A part-paid Razorpay link cannot be cancelled or re-priced, so the
      // team has to look at this one themselves (Task 4 reads the flag).
      if (a.amountChanged && e.amountPaidPaise > 0) patch.flag = AMOUNT_CHANGED_FLAG;
      const { error } = await db().from("fee_installments").update(patch).eq("tenant_id", tenantId).eq("id", a.id);
      if (error) throw error;
      out.updated++;
      if (a.amountChanged) out.amountChanged.push(a.id);
    } else if (a.kind === "remove") {
      const { error } = await db().from("fee_installments").update({ status: "removed", updated_at: now }).eq("tenant_id", tenantId).eq("id", a.id);
      if (error) throw error;
      out.removed++;
    }
  }
  return out;
}

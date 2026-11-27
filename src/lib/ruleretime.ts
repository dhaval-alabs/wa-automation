// When the thing a message is about moves — a masterclass session rescheduled —
// the messages already queued for it are re-timed, not left at the old times.
//
// The caller names the occasion by one event field and its value (the
// masterclass sends field "mc_session_id", value = the session) and the new
// values ("mc_session_at", "mc_session_date", …). Then, for the API key's
// business only:
//   • every PENDING message about that occasion gets the new values in its
//     event data and its values ({{payload.x}} ones; others are kept as they
//     were), and a message timed from a time in the event is re-timed from the
//     new time — or skipped if its moment has now passed;
//   • a timed reminder that was never queued because its moment had already
//     passed (someone who registered 30 hours before: no 48-hour reminder) is
//     queued now if the move makes it possible, for each person who had a
//     message about the occasion from a rule on the same event.
// Sent messages are history and are not touched.

import { db } from "./supabase";
import { ownRows } from "./tenantfilter";
import { getContactByPhone, type Contact } from "./store";
import { computeRuleSchedule, evaluateConditions, mapRule, resolveVariables, type ApiRule } from "./apirules";

type Json = Record<string, unknown>;

export const RETIME_KEY_RE = /^[A-Za-z0-9_]{1,64}$/;

export interface RetimeInput { field: string; value: string; set: Record<string, string> }

export function parseRetime(body: unknown): { ok: true; value: RetimeInput } | { ok: false; error: string } {
  const b = (body ?? {}) as Record<string, unknown>;
  const field = typeof b.field === "string" ? b.field.trim() : "";
  const value = typeof b.value === "string" || typeof b.value === "number" ? String(b.value).trim() : "";
  if (!RETIME_KEY_RE.test(field)) return { ok: false, error: "field must be a plain event field name" };
  if (!value || value.length > 200) return { ok: false, error: "value is required" };
  if (!b.set || typeof b.set !== "object" || Array.isArray(b.set)) return { ok: false, error: "set must be an object of new values" };
  const set: Record<string, string> = {};
  for (const [k, v] of Object.entries(b.set as Record<string, unknown>)) {
    if (!RETIME_KEY_RE.test(k)) return { ok: false, error: `set: "${k}" is not a plain field name` };
    if (k === field) return { ok: false, error: "set cannot change the field that names the occasion" };
    if (typeof v !== "string" && typeof v !== "number") return { ok: false, error: `set.${k} must be text` };
    set[k] = String(v).slice(0, 500);
  }
  if (!Object.keys(set).length) return { ok: false, error: "set has no values" };
  if (Object.keys(set).length > 30) return { ok: false, error: "set has too many values" };
  return { ok: true, value: { field, value, set } };
}

export interface QueuedRow {
  id: string; rule_id: string; phone: string; recipient_name: string | null;
  variables: string[] | null; payload: Json | null; send_after: string; status: string;
}

export type RetimeAction =
  | { kind: "update"; id: string; payload: Json; variables: string[]; sendAfter: string }
  | { kind: "skip"; id: string; payload: Json; detail: string }
  | { kind: "add"; ruleId: string; phone: string; name: string; payload: Json; sendAfter: string; needsContact: boolean };

/** A value is re-resolved only when it reads the event; anything else stays as queued. */
function revalue(rule: ApiRule, old: string[], payload: Json, name: string): string[] {
  const fresh = resolveVariables(rule.variables, { payload, contact: null, phone: "", name });
  return rule.variables.map((tpl, i) => (/\{\{\s*payload\./.test(tpl) ? fresh[i] : (old[i] ?? fresh[i])));
}

/** What to do, decided without the database (so it can be tested whole). */
export function planRetime(rows: QueuedRow[], rules: Map<string, ApiRule>, input: RetimeInput, now = Date.now()): RetimeAction[] {
  const out: RetimeAction[] = [];
  const latestByPhone = new Map<string, QueuedRow>();
  const eventsByPhone = new Map<string, Set<string>>();
  const have = new Set<string>();   // rule|phone already has a message about this occasion

  for (const row of rows) {
    const rule = rules.get(row.rule_id);
    have.add(`${row.rule_id}|${row.phone}`);
    if (rule) {
      const ev = eventsByPhone.get(row.phone) ?? new Set<string>();
      ev.add(rule.eventKey);
      eventsByPhone.set(row.phone, ev);
    }
    const prev = latestByPhone.get(row.phone);
    if (!prev || row.send_after > prev.send_after) latestByPhone.set(row.phone, row);

    if (row.status !== "pending" || !rule) continue;
    const payload = { ...(row.payload ?? {}), ...input.set };
    const name = row.recipient_name ?? "";
    if (rule.anchorField) {
      const sch = computeRuleSchedule(rule, payload, now);
      if ("skip" in sch) { out.push({ kind: "skip", id: row.id, payload, detail: `occasion moved: ${sch.skip}` }); continue; }
      out.push({ kind: "update", id: row.id, payload, variables: revalue(rule, row.variables ?? [], payload, name), sendAfter: sch.sendAfter });
    } else {
      out.push({ kind: "update", id: row.id, payload, variables: revalue(rule, row.variables ?? [], payload, name), sendAfter: row.send_after });
    }
  }

  // Reminders the old time had ruled out, which the new one allows.
  const timed = [...rules.values()].filter(r => r.active && r.anchorField);
  for (const [phone, events] of eventsByPhone) {
    const base = latestByPhone.get(phone)!;
    const payload = { ...(base.payload ?? {}), ...input.set };
    for (const rule of timed) {
      if (!events.has(rule.eventKey) || have.has(`${rule.id}|${phone}`)) continue;
      const needsContact = rule.conditions.some(c => c.source !== "payload" && c.key?.trim());
      if (!needsContact && !evaluateConditions(rule.conditions, { payload, contact: null, now }).pass) continue;
      const sch = computeRuleSchedule(rule, payload, now);
      if ("skip" in sch) continue;
      out.push({ kind: "add", ruleId: rule.id, phone, name: base.recipient_name ?? "", payload, sendAfter: sch.sendAfter, needsContact });
    }
  }
  return out;
}

const PAGE = 1000;   // PostgREST returns at most 1000 rows per request, whatever .limit says

/** Re-time the key's business's queued messages about one occasion. */
export async function retimeQueuedSends(input: RetimeInput, now = Date.now()): Promise<{ retimed: number; skipped: number; added: number }> {
  const rows: QueuedRow[] = [];
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await ownRows(db().from("wa_rule_sends").select("id, rule_id, phone, recipient_name, variables, payload, send_after, status"))
      .eq(`payload->>${input.field}`, input.value).order("id", { ascending: true }).range(from, from + PAGE - 1);
    if (error) throw error;
    rows.push(...((data ?? []) as QueuedRow[]));
    if ((data ?? []).length < PAGE) break;
  }
  const result = { retimed: 0, skipped: 0, added: 0 };
  if (!rows.length) return result;

  const { data: ruleRows, error: rErr } = await ownRows(db().from("wa_api_rules").select("*"));
  if (rErr) throw rErr;
  const rules = new Map(((ruleRows ?? []) as Record<string, unknown>[]).map(r => { const m = mapRule(r); return [m.id, m] as const; }));

  for (const a of planRetime(rows, rules, input, now)) {
    if (a.kind === "update") {
      const { data } = await db().from("wa_rule_sends").update({ payload: a.payload, variables: a.variables, send_after: a.sendAfter })
        .eq("id", a.id).eq("status", "pending").select("id");
      if (data?.length) result.retimed++;
    } else if (a.kind === "skip") {
      const { data } = await db().from("wa_rule_sends").update({ status: "skipped", payload: a.payload, detail: a.detail, processed_at: new Date(now).toISOString() })
        .eq("id", a.id).eq("status", "pending").select("id");
      if (data?.length) result.skipped++;
    } else {
      const rule = rules.get(a.ruleId)!;
      let contact: Contact | null = null;
      if (a.needsContact) {
        contact = await getContactByPhone(a.phone).catch(() => null);
        if (!evaluateConditions(rule.conditions, { payload: a.payload, contact, now }).pass) continue;
      }
      const variables = resolveVariables(rule.variables, { payload: a.payload, contact, phone: a.phone, name: a.name });
      const { error } = await db().from("wa_rule_sends").insert({
        rule_id: rule.id, phone: a.phone, recipient_name: a.name, variables, payload: a.payload, send_after: a.sendAfter,
      });
      if (!error) result.added++;
    }
  }
  return result;
}

// "Retry failed" for a rule's messages.
//
// A rule's message is built per person when the rule fires: their own template
// values (resolved from {{contact.*}} / {{payload.*}}) and, for a creative rule,
// the session's image. Both are kept on the rule send (wa_rule_sends). The rule's
// History entry holds only the PLACEHOLDERS and no number or image, so a retry
// built from it as a broadcast was refused by Meta (#132001, then #132012).
//
// So a rule's failures go back through the rule: a new rule send per person,
// copying their latest one (values and payload), sent by the rule queue within a
// minute with the rule's number, image and consent checks, and logged under the
// rule's own History entry.

import { db } from "./supabase";
import { ownRows } from "./tenantfilter";
import { pageAll } from "./pagedselect";
import { ruleIdForRoundCampaigns } from "./rulerounds";

const last10 = (p: string) => (p || "").replace(/\D/g, "").slice(-10);

export interface RuleRef { id: string; active: boolean }
export interface RuleSendRow { phone: string; recipient_name: string | null; variables: unknown; payload: unknown; created_at: string }

/** The rule whose History entry this is, if any of these campaigns is one. */
export async function ruleForCampaigns(campaignIds: string[]): Promise<RuleRef | null> {
  if (!campaignIds.length) return null;
  const { data, error } = await ownRows(db().from("wa_api_rules").select("id, active")).in("campaign_id", campaignIds).limit(1);
  if (!error && data?.length) return { id: data[0].id as string, active: data[0].active === true };
  // A round's campaign (rulerounds.ts) belongs to the rule that sent it.
  const ruleId = await ruleIdForRoundCampaigns(campaignIds).catch(() => null);
  if (!ruleId) return null;
  const { data: r } = await ownRows(db().from("wa_api_rules").select("id, active")).eq("id", ruleId).maybeSingle();
  return r ? { id: r.id as string, active: r.active === true } : null;
}

/** Pure: each wanted person's latest rule send, by last ten digits. */
export function latestRuleSendPerPerson(rows: RuleSendRow[], phones: string[]): Map<string, RuleSendRow> {
  const wanted = new Set(phones.map(last10).filter(k => k.length === 10));
  const out = new Map<string, RuleSendRow>();
  for (const r of rows) {
    const k = last10(r.phone);
    if (!wanted.has(k)) continue;
    const cur = out.get(k);
    if (!cur || Date.parse(r.created_at) > Date.parse(cur.created_at)) out.set(k, r);
  }
  return out;
}

/**
 * Queue the rule again for these people, now, with their own values. Returns how
 * many were queued, and how many had no earlier send from this rule to copy.
 */
export async function requeueRuleSends(rule: RuleRef, phones: string[]): Promise<{ queued: number; missing: number }> {
  const rows = await pageAll<RuleSendRow>(
    () => ownRows(db().from("wa_rule_sends").select("phone, recipient_name, variables, payload, created_at")).eq("rule_id", rule.id).order("id"),
    { label: "rule_retry" },
  );
  const latest = latestRuleSendPerPerson(rows, phones);
  const now = new Date().toISOString();
  const insert = [...latest.values()].map(r => ({
    rule_id: rule.id, phone: r.phone, recipient_name: r.recipient_name ?? "",
    variables: r.variables, payload: r.payload, send_after: now, status: "pending",
  }));
  for (let i = 0; i < insert.length; i += 200) {
    const { error } = await db().from("wa_rule_sends").insert(insert.slice(i, i + 200));
    if (error) throw new Error(`Could not queue the retry: ${error.message}`);
  }
  const asked = new Set(phones.map(last10).filter(k => k.length === 10)).size;
  return { queued: insert.length, missing: asked - insert.length };
}

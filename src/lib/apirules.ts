import { db } from "./supabase";
import { ownRows } from "./tenantfilter";
import { createCampaign, getContactByPhone, dailySentCount, type Contact } from "./store";
import { sendCampaign, templateHeaderFormat, type TemplateHeader } from "./whatsapp";
import { alertAdminsOnce } from "./adminalert";
import { credsFor } from "./channels";
import { getDailyCap } from "./quota";
import { recordSeenEvent } from "./seenevents";
import { recordContactEvent } from "./contactevents";

// ── API broadcasting rules engine ─────────────────────────────────────────────
// One generic inbound event (name + phone + free-form data) fans out through
// portal-defined rules. Each rule = conditions + template + variable mapping +
// delay + allowed send window + frequency cap. Sends are queued in
// wa_rule_sends and drained by the cron, logging under the rule's hidden
// campaign so the campaign dashboard (funnel/clicks/replies) covers API sends.

export type RuleConditionSource = "payload" | "contact_attr" | "contact_tag" | "contact_field";
// in_future: the field is a date/time (read like a timing field, see parseAnchor)
// that has not happened yet. With "check again before sending" it stops a
// message about an event once the event has started (a "finish registering"
// nudge the morning after the masterclass).
export type RuleConditionOp = "equals" | "not_equals" | "contains" | "exists" | "gt" | "lt" | "in_future";

export interface RuleCondition { source: RuleConditionSource; key: string; op: RuleConditionOp; value: string }

export interface ApiRule {
  id: string;
  campaignId: string | null;
  name: string;
  active: boolean;
  eventKey: string;
  conditions: RuleCondition[];
  templateName: string;
  languageCode: string;
  variables: string[];
  headerImageUrl: string | null;
  delayValue: number;
  delayUnit: "minutes" | "hours" | "days";
  windowStartHour: number | null;
  windowEndHour: number | null;
  frequencyCapHours: number;
  channelId: string | null;     // which WhatsApp number this rule sends from
  // Timed from a time in the event instead of from its arrival: the delay is
  // then sent `before`/`after` payload[anchorField] ("1 day before mc_session_at").
  anchorField: string | null;
  anchorDirection: "before" | "after" | null;
  // Check the rule's conditions again just before sending, and cancel if they
  // no longer hold ("still not verified" when the nudge comes due).
  recheckAtSend: boolean;
  // Where the header image comes from (0130). "fixed": headerImageUrl, as
  // before. "creative": the campaign's creatives, chosen when the message is
  // sent: set creativeSet, round from payload[creativeRefField].
  headerImageMode: "fixed" | "creative";
  creativeSet: string | null;
  creativeRefField: string | null;
  tenantId: string | null;
  createdAt: string;
}

export function mapRule(r: Record<string, unknown>): ApiRule {
  return {
    id: r.id as string,
    campaignId: (r.campaign_id as string | null) ?? null,
    name: r.name as string,
    active: r.active as boolean,
    eventKey: r.event_key as string,
    conditions: (r.conditions as RuleCondition[]) ?? [],
    templateName: r.template_name as string,
    languageCode: (r.language_code as string) ?? "en_US",
    variables: (r.variables as string[]) ?? [],
    headerImageUrl: (r.header_image_url as string | null) ?? null,
    delayValue: (r.delay_value as number) ?? 0,
    delayUnit: (r.delay_unit as ApiRule["delayUnit"]) ?? "minutes",
    windowStartHour: (r.window_start_hour as number | null) ?? null,
    windowEndHour: (r.window_end_hour as number | null) ?? null,
    frequencyCapHours: (r.frequency_cap_hours as number) ?? 0,
    channelId: (r.channel_id as string | null) ?? null,
    anchorField: (r.anchor_field as string | null) || null,
    anchorDirection: r.anchor_direction === "before" || r.anchor_direction === "after" ? r.anchor_direction : null,
    recheckAtSend: r.recheck_at_send === true,
    headerImageMode: r.header_image_mode === "creative" ? "creative" : "fixed",
    creativeSet: (r.creative_set as string | null) || null,
    creativeRefField: (r.creative_ref_field as string | null) || null,
    tenantId: (r.tenant_id as string | null) ?? null,
    createdAt: r.created_at as string,
  };
}

// ── CRUD ──────────────────────────────────────────────────────────────────────

export async function listRules(): Promise<ApiRule[]> {
  // ownRows: the company's client is not confined to its own rows, so its
  // API broadcasting page listed every business's rules.
  const { data, error } = await ownRows(db().from("wa_api_rules").select("*")).order("created_at", { ascending: false });
  if (error) throw error;
  return (data ?? []).map(mapRule);
}

/**
 * The number a rule sends from, found by its History entry. That entry is only
 * an analytics anchor (saveRule) and carries no number of its own, so anything
 * that sends again for it (Retry failed) asks here.
 */
export async function ruleChannelForCampaign(campaignId: string): Promise<string | null> {
  const { data } = await ownRows(db().from("wa_api_rules").select("channel_id")).eq("campaign_id", campaignId).not("channel_id", "is", null).limit(1);
  return ((data?.[0] as { channel_id?: string | null } | undefined)?.channel_id) ?? null;
}

export async function saveRule(input: Partial<ApiRule> & { name: string; eventKey: string; templateName: string }): Promise<ApiRule> {
  // Each rule owns a hidden campaign so its sends get funnel + click analytics.
  let campaignId = input.campaignId ?? null;
  if (!input.id && !campaignId) {
    const c = await createCampaign({
      name: `API rule: ${input.name}`,
      templateName: input.templateName,
      languageCode: input.languageCode ?? "en_US",
      variables: input.variables ?? [],
      headerImageUrl: input.headerImageUrl ?? null,
      status: "sent",            // not a sendable campaign — just an analytics anchor
      audience: { mode: "recipients" },
    });
    campaignId = c.id;
  }
  const row = {
    name: input.name,
    active: input.active ?? true,
    event_key: input.eventKey.trim(),
    conditions: (input.conditions ?? []).filter(c => c.key?.trim()),
    template_name: input.templateName.trim(),
    language_code: input.languageCode ?? "en_US",
    variables: input.variables ?? [],
    header_image_url: input.headerImageUrl?.trim() || null,
    delay_value: input.delayValue ?? 0,
    delay_unit: input.delayUnit ?? "minutes",
    window_start_hour: input.windowStartHour ?? null,
    window_end_hour: input.windowEndHour ?? null,
    frequency_cap_hours: input.frequencyCapHours ?? 0,
    channel_id: input.channelId ?? null,
    ...(campaignId ? { campaign_id: campaignId } : {}),
    // Written only when used, so rules keep saving before 0122 is applied.
    ...(input.anchorField?.trim() ? {
      anchor_field: input.anchorField.trim(),
      anchor_direction: input.anchorDirection === "after" ? "after" : "before",
    } : input.id ? { anchor_field: null, anchor_direction: null } : {}),
    ...(input.recheckAtSend ? { recheck_at_send: true } : input.id ? { recheck_at_send: false } : {}),
    // Written only when used, so rules keep saving before 0130 is applied.
    ...(input.headerImageMode === "creative" && input.creativeSet?.trim() ? {
      header_image_mode: "creative",
      creative_set: input.creativeSet.trim(),
      creative_ref_field: input.creativeRefField?.trim() || DEFAULT_CREATIVE_REF_FIELD,
    } : input.id ? { header_image_mode: null, creative_set: null, creative_ref_field: null } : {}),
  };
  const write = (r: Record<string, unknown>) => input.id
    ? db().from("wa_api_rules").update(r).eq("id", input.id).select().single()
    : db().from("wa_api_rules").insert(r).select().single();
  let { data, error } = await write(row);
  // Before 0122 the timing columns do not exist. A rule that does not use them
  // still saves; one that does fails here with the database's own message.
  if (error && (error.code === "PGRST204" || error.code === "42703") && !input.anchorField?.trim() && !input.recheckAtSend) {
    const { anchor_field: _a, anchor_direction: _d, recheck_at_send: _r, ...rest } = row as Record<string, unknown>;
    ({ data, error } = await write(rest));
  }
  if (error) throw error;
  return mapRule(data as Record<string, unknown>);
}

export async function setRuleActive(id: string, active: boolean): Promise<void> {
  const { error } = await db().from("wa_api_rules").update({ active }).eq("id", id);
  if (error) throw error;
}

export async function deleteRule(id: string): Promise<void> {
  const { error } = await db().from("wa_api_rules").delete().eq("id", id);
  if (error) throw error;
}

// ── Evaluation ────────────────────────────────────────────────────────────────

type Json = Record<string, unknown>;

// "a.b.c" path lookup into the event payload.
function dig(obj: Json | undefined, path: string): unknown {
  let cur: unknown = obj;
  for (const part of path.split(".")) {
    if (cur === null || typeof cur !== "object") return undefined;
    cur = (cur as Json)[part];
  }
  return cur;
}

function conditionValue(c: RuleCondition, ctx: { payload: Json; contact: Contact | null }): unknown {
  switch (c.source) {
    case "payload": return dig(ctx.payload, c.key);
    case "contact_attr": return ctx.contact?.attributes?.[c.key];
    case "contact_tag": return ctx.contact?.tags?.includes(c.key) ? c.key : undefined;
    case "contact_field": {
      const f = c.key as keyof Contact;
      const v = ctx.contact?.[f];
      return typeof v === "string" ? v : undefined;
    }
  }
}

export function evaluateConditions(conds: RuleCondition[], ctx: { payload: Json; contact: Contact | null; now?: number }): { pass: boolean; failed?: string } {
  const now = ctx.now ?? Date.now();
  for (const c of conds) {
    if (!c.key?.trim()) continue;
    const actual = conditionValue(c, ctx);
    const a = actual === undefined || actual === null ? "" : String(actual);
    const expected = c.value ?? "";
    const label = c.op === "in_future" ? `${c.source}.${c.key} is still ahead` : `${c.source}.${c.key} ${c.op} "${expected}"`;
    const num = (s: string) => parseFloat(s);
    const ok =
      c.op === "exists" ? a !== "" :
      c.op === "equals" ? a.trim().toLowerCase() === expected.trim().toLowerCase() :
      c.op === "not_equals" ? a.trim().toLowerCase() !== expected.trim().toLowerCase() :
      c.op === "contains" ? a.toLowerCase().includes(expected.trim().toLowerCase()) :
      c.op === "gt" ? !isNaN(num(a)) && num(a) > num(expected) :
      c.op === "lt" ? !isNaN(num(a)) && num(a) < num(expected) :
      c.op === "in_future" ? (() => { const t = parseAnchor(actual); return t !== null && t > now; })() :
      false;
    if (!ok) return { pass: false, failed: label };
  }
  return { pass: true };
}

// Variable mapping: each template variable can be a literal or use tokens —
// {{payload.x.y}}, {{contact.name}}, {{contact.phone}}, {{contact.email}}, {{contact.attr.key}}.
export function resolveVariables(templateVars: string[], ctx: { payload: Json; contact: Contact | null; phone: string; name: string }): string[] {
  return templateVars.map(v => v.replace(/\{\{\s*([\w.]+)\s*\}\}/g, (_m, token: string) => {
    if (token.startsWith("payload.")) { const val = dig(ctx.payload, token.slice(8)); return val === undefined || val === null ? "" : String(val); }
    if (token === "contact.name") return ctx.contact?.name || ctx.name || "";
    if (token === "contact.phone") return ctx.contact?.phone || ctx.phone;
    if (token === "contact.email") return ctx.contact?.email ?? "";
    if (token.startsWith("contact.attr.")) return ctx.contact?.attributes?.[token.slice(13)] ?? "";
    return "";
  }));
}

const IST_OFFSET_MS = 5.5 * 3600_000;

// now + delay, then shifted forward into the rule's allowed window (IST hours).
export function computeSendAfter(rule: Pick<ApiRule, "delayValue" | "delayUnit" | "windowStartHour" | "windowEndHour">, now = Date.now()): string {
  const mult = rule.delayUnit === "days" ? 86_400_000 : rule.delayUnit === "hours" ? 3_600_000 : 60_000;
  let t = now + Math.max(0, rule.delayValue) * mult;
  const start = rule.windowStartHour, end = rule.windowEndHour;
  if (start !== null && end !== null && start < end) {
    const ist = new Date(t + IST_OFFSET_MS);
    const hour = ist.getUTCHours() + ist.getUTCMinutes() / 60;
    if (hour < start) t += (start - hour) * 3600_000;
    else if (hour >= end) t += (24 - hour + start) * 3600_000;   // hold until tomorrow's window opens
  }
  return new Date(t).toISOString();
}

// ── Timed from a time in the event ──────────────────────────────────────────

/**
 * A moment carried in an event, as epoch ms. ISO with a zone is taken as is;
 * ISO without one, and a bare date, are IST (the masterclass and every Indian
 * booking system send local times); numbers are unix seconds or ms. Anything
 * else is null — the caller skips rather than guessing.
 */
export function parseAnchor(v: unknown): number | null {
  if (typeof v === "number" && Number.isFinite(v)) return v < 1e12 ? v * 1000 : v;
  if (typeof v !== "string" || !v.trim()) return null;
  const s = v.trim();
  if (/^\d{9,13}$/.test(s)) return parseAnchor(Number(s));
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return Date.parse(`${s}T00:00:00+05:30`);
  if (/^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(:\d{2}(\.\d+)?)?$/.test(s)) return Date.parse(`${s.replace(" ", "T")}+05:30`);
  if (!/^\d{4}-\d{2}-\d{2}T/.test(s)) return null;
  const t = Date.parse(s);
  return Number.isFinite(t) ? t : null;
}

type TimingRule = Pick<ApiRule, "delayValue" | "delayUnit" | "windowStartHour" | "windowEndHour" | "anchorField" | "anchorDirection">;

const delayMs = (r: Pick<ApiRule, "delayValue" | "delayUnit">) =>
  Math.max(0, r.delayValue) * (r.delayUnit === "days" ? 86_400_000 : r.delayUnit === "hours" ? 3_600_000 : 60_000);

/**
 * When a rule's message should go, or why it should not. A rule without a time
 * field keeps today's "delay after the event arrives". With one:
 * - no usable time in the event → skipped (never sent at once by mistake);
 * - `before`: the reminder time already gone → skipped; outside the send
 *   window it moves EARLIER (to the window's close that day, or the day before),
 *   since a reminder after the thing it reminds about is useless;
 * - `after`: a time in the past sends now; the window moves it later.
 */
export function computeRuleSchedule(rule: TimingRule, payload: Json, now = Date.now()): { sendAfter: string } | { skip: string } {
  if (!rule.anchorField) return { sendAfter: computeSendAfter(rule, now) };
  const anchor = parseAnchor(dig(payload, rule.anchorField));
  if (anchor === null) return { skip: `no usable ${rule.anchorField} in the event` };
  if (rule.anchorDirection === "after") {
    const t = Math.max(now, anchor + delayMs(rule));
    return { sendAfter: computeSendAfter({ ...rule, delayValue: 0 }, t) };
  }
  let t = anchor - delayMs(rule);
  const start = rule.windowStartHour, end = rule.windowEndHour;
  if (start !== null && end !== null && start < end) {
    const ist = new Date(t + IST_OFFSET_MS);
    const hour = ist.getUTCHours() + ist.getUTCMinutes() / 60 + ist.getUTCSeconds() / 3600;
    if (hour >= end) t -= (hour - end) * 3600_000;                 // back to today's close
    else if (hour < start) t -= (hour + 24 - end) * 3600_000;      // back to yesterday's close
  }
  if (t <= now) return { skip: `too late: the ${rule.anchorField} reminder time has passed` };
  return { sendAfter: new Date(t).toISOString() };
}

/**
 * Last look before a queued message goes out. A `before` reminder that waited
 * past its time is skipped; a rule that asked for it has its conditions checked
 * again against the contact as it is now.
 */
export function sendTimeVerdict(
  rule: TimingRule & Pick<ApiRule, "recheckAtSend" | "conditions">,
  payload: Json, contact: Contact | null, now = Date.now(),
): { send: true } | { status: "skipped" | "cancelled"; detail: string } {
  if (rule.anchorField && rule.anchorDirection !== "after") {
    const anchor = parseAnchor(dig(payload, rule.anchorField));
    if (anchor !== null && now >= anchor) return { status: "skipped", detail: `too late: ${rule.anchorField} has passed` };
  }
  if (rule.recheckAtSend) {
    const cond = evaluateConditions(rule.conditions, { payload, contact, now });
    if (!cond.pass) return { status: "cancelled", detail: `condition no longer holds: ${cond.failed}` };
  }
  return { send: true };
}

// ── Frequency cap scope ─────────────────────────────────────────────────────

const SCOPE_FIELD_RE = /^[A-Za-z0-9_]{1,64}$/;

/**
 * Which occasion a send is about, for the frequency cap. A rule timed from a
 * time in the event (a reminder before a session) is about that time; a rule
 * that takes its image from a campaign round is about that round (one
 * masterclass session). The cap then counts only earlier sends about the same
 * occasion, so verifying for next week's session two days after this week's
 * still queues next week's reminders. It used to count every earlier send,
 * and silently dropped all four reminders for the new session.
 *
 * Null (cap over every send, as before) when the rule has no such field, the
 * event does not carry it, or the field is not a plain top-level key (it goes
 * into a database filter, so nothing else is allowed in).
 */
export function capScope(rule: Pick<ApiRule, "anchorField" | "headerImageMode" | "creativeRefField">, payload: Json): { field: string; value: string } | null {
  const field = rule.anchorField?.trim()
    || (rule.headerImageMode === "creative" ? (rule.creativeRefField?.trim() || DEFAULT_CREATIVE_REF_FIELD) : "");
  if (!field || !SCOPE_FIELD_RE.test(field)) return null;
  const raw = (payload as Record<string, unknown>)?.[field];
  const value = typeof raw === "string" || typeof raw === "number" ? String(raw).trim() : "";
  return value ? { field, value } : null;
}

// ── Event processing ─────────────────────────────────────────────────────────

export interface RuleFireResult {
  ruleId: string;
  rule: string;
  outcome: "scheduled" | "skipped" | "dry_run_match";
  detail?: string;
  sendAfter?: string;
  variables?: string[];
}

export async function processEvent(params: {
  event: string;
  phone: string;
  name?: string;
  payload?: Json;
  dryRun?: boolean;
}): Promise<RuleFireResult[]> {
  const payload = params.payload ?? {};
  // What the simple rule editor offers in its dropdowns (seenevents.ts): names
  // and kinds only, fire-and-forget, never for a dry run.
  if (!params.dryRun) void recordSeenEvent(params.event.trim(), (params.payload ?? {}) as Record<string, unknown>);
  // Kept per person for a broadcast's results (contactevents.ts). Awaited so a
  // serverless function can't end first; it never throws.
  if (!params.dryRun) await recordContactEvent(params.event.trim(), params.phone, (params.payload ?? {}) as Record<string, unknown>);
  // ownRows: on the company's unconfined client an event name matched every
  // business's rules and queued their sends (tenantfilter.ts).
  const { data, error } = await ownRows(db().from("wa_api_rules").select("*")).eq("event_key", params.event.trim()).eq("active", true);
  if (error) throw error;
  const rules = (data ?? []).map(mapRule);
  if (!rules.length) return [];

  const contact = await getContactByPhone(params.phone).catch(() => null);
  const results: RuleFireResult[] = [];

  for (const rule of rules) {
    const base = { ruleId: rule.id, rule: rule.name };

    const cond = evaluateConditions(rule.conditions, { payload, contact });
    if (!cond.pass) { results.push({ ...base, outcome: "skipped", detail: `condition failed: ${cond.failed}` }); continue; }

    // Frequency cap — has this rule already messaged this contact recently?
    // About the same occasion only (capScope): a reminder for next week's
    // session is a different message from this week's, not a repeat of it.
    if (rule.frequencyCapHours > 0) {
      const since = new Date(Date.now() - rule.frequencyCapHours * 3600_000).toISOString();
      let capQuery = db().from("wa_rule_sends").select("id", { count: "exact", head: true })
        .eq("rule_id", rule.id).eq("phone", params.phone.replace(/\D/g, ""))
        .in("status", ["pending", "sending", "sent"]).gte("created_at", since);
      const scope = capScope(rule, payload);
      if (scope) capQuery = capQuery.eq(`payload->>${scope.field}`, scope.value);
      const { count } = await capQuery;
      if ((count ?? 0) > 0) { results.push({ ...base, outcome: "skipped", detail: `frequency cap (${rule.frequencyCapHours}h)` }); continue; }
    }

    const variables = resolveVariables(rule.variables, { payload, contact, phone: params.phone, name: params.name ?? "" });
    const schedule = computeRuleSchedule(rule, payload);
    if ("skip" in schedule) { results.push({ ...base, outcome: "skipped", detail: schedule.skip }); continue; }
    const sendAfter = schedule.sendAfter;

    if (params.dryRun) { results.push({ ...base, outcome: "dry_run_match", sendAfter, variables }); continue; }

    const { error: insErr } = await db().from("wa_rule_sends").insert({
      rule_id: rule.id,
      phone: params.phone.replace(/\D/g, ""),
      recipient_name: params.name ?? contact?.name ?? "",
      variables,
      payload,
      send_after: sendAfter,
    });
    if (insErr) results.push({ ...base, outcome: "skipped", detail: insErr.message });
    else results.push({ ...base, outcome: "scheduled", sendAfter, variables });
  }
  return results;
}

// ── Stranded claims ──────────────────────────────────────────────────────────
//
// drainRuleSends claims a row by flipping it pending → sending, then writes a
// terminal status once the send returns. If the process dies in between — the
// function hits maxDuration, a deploy lands mid-drain, the runner is killed —
// the row stays `sending` for good: the drain only ever selects `pending`, so
// nothing ever looks at it again.
//
// That is worse than one lost send. The frequency cap above counts
// pending/sending/sent, so a single stranded row SUPPRESSES that rule for that
// phone for the whole cap window. A lead who filled in the form is never
// welcomed, never retried, and nothing anywhere says so — the same shape as an
// after-hours enquiry falling into a flow dead end.
//
// Both other queues here already answer this. wa_send_queue reclaims a claim
// older than CLAIM_TTL_MS (0072, after 1,739 duplicate sends taught it), and
// wa_sequence_enrollments takes a five-minute lease with a comment saying
// exactly why. This queue was the exception, so it gets the same fifteen
// minutes rather than a third opinion about when a claim is abandoned.
const CLAIM_TTL_MS = 15 * 60_000;

// A row still unfinished a day after it came due is not going to finish. Left
// alone it would bounce between sending and pending indefinitely, which is a
// queue quietly working on nothing; given a terminal status it shows up as a
// failure with a reason, which is something somebody can act on.
const ABANDON_AFTER_MS = 24 * 3600_000;

/**
 * Return claims whose runner never came back, and retire the hopeless ones.
 *
 * Run at the top of every drain rather than wired separately into the cron, so
 * there is no arrangement in which the queue is drained without it.
 *
 * The two updates are disjoint by construction — one takes send_after below the
 * abandon cutoff, the other at or above it — so they cannot both touch a row,
 * and running them in either order gives the same result.
 *
 * `processed_at is null` is included deliberately: rows claimed before this
 * existed carry no claim timestamp at all, and they are precisely the ones that
 * have been stuck longest.
 */
export async function reclaimStalledRuleSends(now = new Date()): Promise<{ requeued: number; abandoned: number }> {
  const out = { requeued: 0, abandoned: 0 };
  const stale = `processed_at.is.null,processed_at.lt.${new Date(now.getTime() - CLAIM_TTL_MS).toISOString()}`;
  const abandonBefore = new Date(now.getTime() - ABANDON_AFTER_MS).toISOString();
  try {
    // ownRows: each business's pass reclaims its own stalled rows only.
    const { data: dead } = await ownRows(db().from("wa_rule_sends")
      .update({ status: "failed", detail: "abandoned — claimed by a runner that never finished", processed_at: now.toISOString() }))
      .eq("status", "sending").or(stale).lt("send_after", abandonBefore).select("id");
    out.abandoned = (dead ?? []).length;

    const { data: back } = await ownRows(db().from("wa_rule_sends")
      .update({ status: "pending", detail: "requeued after a stalled claim" }))
      .eq("status", "sending").or(stale).gte("send_after", abandonBefore).select("id");
    out.requeued = (back ?? []).length;
  } catch { /* table missing — same as the drain, there is nothing to do */ }
  return out;
}

// ── Drain (called from the cron) ─────────────────────────────────────────────

// ── Header image (0130) ─────────────────────────────────────────────────────

/** The event field a "creative" rule reads its round from, unless it names another. */
export const DEFAULT_CREATIVE_REF_FIELD = "mc_session_id";

export interface HeaderDeps {
  headerFormat: (template: string, language: string, channel: Awaited<ReturnType<typeof credsFor>>) => Promise<TemplateHeader | null>;
  creativeFor: (tenantId: string, set: string, ref: string | null, template: string) => Promise<{ imageUrl: string } | null>;
}

/**
 * The image this send carries, decided when it is SENT.
 *
 *   template header is not IMAGE  → never an image (Meta refuses an image on a
 *                                   TEXT header; this also protects old rules)
 *   rule uses campaign creatives  → the round's image for the template, else its default
 *   rule has a fixed image        → that image
 *   IMAGE header and no image     → missing: the send is NOT made (Meta would
 *                                   refuse it) and the admins are told
 *
 * When the template cannot be looked up, the rule's own setting is used as
 * before rather than guessing.
 */
export async function ruleHeaderImage(
  rule: Pick<ApiRule, "templateName" | "languageCode" | "headerImageUrl" | "headerImageMode" | "creativeSet" | "creativeRefField" | "tenantId">,
  payload: Json,
  channel: Awaited<ReturnType<typeof credsFor>>,
  deps: HeaderDeps,
): Promise<{ url: string | null } | { missing: string; ref: string | null }> {
  const format = await deps.headerFormat(rule.templateName, rule.languageCode, channel);
  if (format && format !== "IMAGE") return { url: null };

  if (rule.headerImageMode === "creative" && rule.creativeSet && rule.tenantId) {
    const raw = dig(payload, rule.creativeRefField || DEFAULT_CREATIVE_REF_FIELD);
    const ref = typeof raw === "string" || typeof raw === "number" ? String(raw).trim() || null : null;
    const chosen = await deps.creativeFor(rule.tenantId, rule.creativeSet, ref, rule.templateName);
    if (chosen) return { url: chosen.imageUrl };
    if (format === "IMAGE") return { missing: `No image for ${rule.templateName} in the ${rule.creativeSet} creatives${ref ? ` (round ${ref})` : " (current round)"}.`, ref };
    return { url: null };
  }
  if (format === "IMAGE" && !rule.headerImageUrl) return { missing: `${rule.templateName} has an image header and this rule has no image.`, ref: null };
  return { url: rule.headerImageUrl };
}

const liveHeaderDeps: HeaderDeps = {
  headerFormat: (t, l, ch) => templateHeaderFormat(t, l, ch),
  creativeFor: async (tenantId, set, ref, template) => {
    const { creativeFor } = await import("./creatives");
    return creativeFor(tenantId, set, ref, template);
  },
};

export async function drainRuleSends(max = 100): Promise<{ sent: number; failed: number; skipped: number; requeued: number }> {
  const out = { sent: 0, failed: 0, skipped: 0, requeued: 0 };

  // Before anything else: hand back the rows a dead runner is still holding, so
  // they are in this pass rather than waiting for one that never comes.
  const reclaimed = await reclaimStalledRuleSends();
  out.requeued = reclaimed.requeued;
  out.failed += reclaimed.abandoned;

  let due: Record<string, unknown>[] = [];
  try {
    // ownRows: the cron's company pass is unconfined; without it this took every
    // business's due work as the company's (store.ts getDueScheduledCampaigns).
    const { data } = await ownRows(db().from("wa_rule_sends").select("*"))
      .eq("status", "pending").lte("send_after", new Date().toISOString())
      .order("send_after", { ascending: true }).limit(max);
    due = data ?? [];
  } catch { return out; }   // table missing → nothing to do
  if (!due.length) return out;

  const headroom = Math.max(0, (await getDailyCap()) - (await dailySentCount().catch(() => 0)));
  const ruleCache = new Map<string, ApiRule | null>();

  for (const row of due) {
    if (out.sent >= headroom) break;
    const id = row.id as string;
    // Atomic claim — only one runner wins this row. processed_at is stamped
    // here as well as on completion: it is the only record of WHEN the claim
    // was taken, and without it a claim left behind by a dead runner cannot be
    // told from one taken a second ago.
    const { data: claimed } = await db().from("wa_rule_sends")
      .update({ status: "sending", processed_at: new Date().toISOString() })
      .eq("id", id).eq("status", "pending").select("id");
    if (!claimed?.length) continue;

    const ruleId = row.rule_id as string;
    if (!ruleCache.has(ruleId)) {
      const { data: r } = await db().from("wa_api_rules").select("*").eq("id", ruleId).maybeSingle();
      ruleCache.set(ruleId, r ? mapRule(r) : null);
    }
    const rule = ruleCache.get(ruleId);
    const finish = (status: string, detail?: string) =>
      db().from("wa_rule_sends").update({ status, detail: detail ?? null, processed_at: new Date().toISOString() }).eq("id", id);

    if (!rule) { await finish("failed", "rule deleted"); out.failed++; continue; }
    if (!rule.active) { await finish("cancelled", "rule deactivated"); out.skipped++; continue; }

    const contactNow = rule.recheckAtSend ? await getContactByPhone(row.phone as string).catch(() => null) : null;
    const verdict = sendTimeVerdict(rule, (row.payload as Json) ?? {}, contactNow);
    if (!("send" in verdict)) { await finish(verdict.status, verdict.detail); out.skipped++; continue; }

    const channel = await credsFor(rule.channelId);
    const header = await ruleHeaderImage(rule, (row.payload as Json) ?? {}, channel, liveHeaderDeps).catch(() => ({ url: rule.headerImageUrl }));
    if ("missing" in header) {
      await finish("failed", `No image: ${header.missing}`);
      out.failed++;
      if (rule.tenantId) {
        void alertAdminsOnce(rule.tenantId, `creative_missing:${rule.id}:${header.ref ?? "current"}`, {
          subject: `A WhatsApp message was not sent: "${rule.name}" has no image`,
          text: `The automatic message "${rule.name}" uses the template ${rule.templateName}, which needs an image, and none was found. ${header.missing}\n\n`
            + "The message was not sent. Add the image for this template (or a default image) to the campaign's creatives, "
            + "and the next messages will go out with it. Messages that already failed are not re-sent.",
        });
      }
      continue;
    }

    try {
      // One-recipient campaign send → logs under the rule's hidden campaign,
      // so opt-outs, click tracking, and the funnel dashboard all apply.
      const r = await sendCampaign({
        campaignId: rule.campaignId ?? "",
        templateName: rule.templateName,
        languageCode: rule.languageCode,
        variables: (row.variables as string[]) ?? [],
        recipients: [{ phone: row.phone as string, fullName: (row.recipient_name as string) ?? "" }],
        headerImageUrl: header.url,
        channel,
      });
      if (r.sentCount > 0) { await finish("sent"); out.sent++; }
      // The real reason ("no opt-in on record", "opted out", a paused
      // subscription), not always "opted out": a Marketing message held for
      // lack of consent read as if the person had unsubscribed.
      else if (r.skippedCount > 0) { await finish("skipped", r.skipReasons[0]?.replace(/^\d+\s+/, "") || r.errors[0] || "skipped"); out.skipped++; }
      else { await finish("failed", r.errors[0] ?? "send failed"); out.failed++; }
    } catch (err) {
      await finish("failed", err instanceof Error ? err.message : String(err));
      out.failed++;
    }
  }
  return out;
}

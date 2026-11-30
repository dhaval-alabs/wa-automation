// What people did after a broadcast: registered, verified, ordered, paid.
//
// Events reach Mindbird from a business's other systems (POST /api/events,
// inbound integrations) and run its rules (apirules.ts). Each one is also kept
// here, per person, so a broadcast's page can say how many of the people it
// reached went on to do each thing.
//
// Kept: the business, the last ten digits of the phone, the event name, when,
// and a short source read from the event's UTM fields ("whatsapp /
// past_registrants"). Nothing else from the event: it carries names, emails and
// personal links, and results need none of them.
//
// Counted: each person the broadcast REACHED, from their own first send (a paced
// broadcast reaches people over days), once per event, within RESULT_WINDOW_DAYS.
//
// What counts depends on what the message is for, so it is set per TEMPLATE (an
// invite counts sign-ups, a reminder counts attendance, a fee reminder counts
// nothing), and one broadcast can override its template. Nothing set = nothing
// counted: an unrelated event is never shown as a broadcast's result.

import { db } from "./supabase";
import { ownRows } from "./tenantfilter";
import { pageAll } from "./pagedselect";
import { aiTenantId } from "./ai-tenant";
import { humanize } from "./rulechoices";
import { getSetting } from "./store";
import type { LogRow } from "./campaignrecipients";

export const RESULT_WINDOW_DAYS = 7;
const WINDOW_MS = RESULT_WINDOW_DAYS * 86_400_000;
const MAX_RESULTS = 6;
const EVENT_RE = /^[A-Za-z0-9_.:-]{1,100}$/;
export const TEMPLATE_RESULTS_SETTING = "template_result_events";
export const BROADCAST_RESULTS_SETTING = "broadcast_result_events";
const MAX_TEMPLATES = 300;
const MAX_BROADCASTS = 300;
const KEY_RE = /^[A-Za-z0-9_:.-]{1,200}$/;

export interface ContactEvent { phone10: string; event: string; occurredAt: string; source: string | null }
export interface ResultEvent { event: string; label: string }
export interface ResultLine { event: string; label: string; people: number; bySource: { source: string; people: number }[] }
/** What a broadcast counts, and where that came from: its own choice, its template's, or nothing. */
export interface ResultChoice { events: ResultEvent[]; from: "broadcast" | "template" | "none"; template: string }
export interface CampaignResults { reached: number; windowDays: number; from: ResultChoice["from"]; template: string; results: ResultLine[] }
export type ResultMap = Record<string, ResultEvent[]>;

const last10 = (p: string) => (p || "").replace(/\D/g, "").slice(-10);
const clip = (s: string, n: number) => s.trim().slice(0, n);

/** "source / campaign" from an event's UTM fields (utm_source, mc_utm_source, …), or null. */
export function eventSource(payload: Record<string, unknown>): string | null {
  const pick = (suffix: string) => {
    for (const [k, v] of Object.entries(payload ?? {})) {
      if (k.toLowerCase().endsWith(suffix) && typeof v === "string" && v.trim()) return clip(v, 60);
    }
    return null;
  };
  const parts = [pick("utm_source"), pick("utm_campaign")].filter((x): x is string => !!x);
  return parts.length ? clip(parts.join(" / "), 120) : null;
}

/** The row kept for one event, or null when there is no business, no real phone or no name. */
export function eventRow(tenantId: string | null, event: string, phone: string, payload: Record<string, unknown>, at: string) {
  const name = (event ?? "").trim();
  const phone10 = last10(phone);
  if (!tenantId || !EVENT_RE.test(name) || phone10.length !== 10) return null;
  return { tenant_id: tenantId, phone10, event: name, occurred_at: at, source: eventSource(payload), origin: "api" as const };
}

/**
 * Keep one event. Never throws and never slows the event down by failing: it
 * only feeds a report. The business is server-derived (ai-tenant.ts); none
 * means nothing is kept, never "the company".
 */
export async function recordContactEvent(event: string, phone: string, payload: Record<string, unknown>): Promise<void> {
  try {
    const row = eventRow(aiTenantId(), event, phone, payload, new Date().toISOString());
    if (!row) return;
    await db().from("wa_contact_events").upsert(row, { onConflict: "tenant_id,phone10,event,occurred_at", ignoreDuplicates: true });
  } catch { /* a report must never break the event it watches */ }
}

/** When the broadcast first reached each person (sent, delivered or read), by last ten digits. */
export function reachedAt(rows: LogRow[]): Map<string, string> {
  const out = new Map<string, string>();
  for (const r of rows) {
    if (!r.sent_at || !["sent", "delivered", "read"].includes(r.status)) continue;
    const k = last10(r.phone);
    if (k.length !== 10) continue;
    const cur = out.get(k);
    if (!cur || Date.parse(r.sent_at) < Date.parse(cur)) out.set(k, r.sent_at);
  }
  return out;
}

/** The business's chosen results: up to 6 valid events, once each, in order, each with a label. */
export function parseResultEvents(raw: unknown): ResultEvent[] {
  if (!Array.isArray(raw)) return [];
  const out: ResultEvent[] = [];
  for (const x of raw) {
    if (!x || typeof x !== "object") continue;
    const event = String((x as { event?: unknown }).event ?? "").trim();
    if (!EVENT_RE.test(event) || out.some(o => o.event === event)) continue;
    const label = clip(String((x as { label?: unknown }).label ?? ""), 40) || humanize(event);
    out.push({ event, label });
    if (out.length >= MAX_RESULTS) break;
  }
  return out;
}

/** A stored map (template or broadcast → results). Bad keys and events dropped; an empty list is kept: it means "none". */
export function parseResultMap(raw: unknown): ResultMap {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const out: ResultMap = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (!KEY_RE.test(k) || !Array.isArray(v)) continue;
    out[k] = parseResultEvents(v);
  }
  return out;
}

/** A broadcast's own choice wins, then its template's; with neither, nothing is counted. */
export function resolveResultChoice(template: string, scopeKey: string, templates: ResultMap, broadcasts: ResultMap): ResultChoice {
  if (Object.prototype.hasOwnProperty.call(broadcasts, scopeKey)) return { events: broadcasts[scopeKey], from: "broadcast", template };
  if (Object.prototype.hasOwnProperty.call(templates, template)) return { events: templates[template], from: "template", template };
  return { events: [], from: "none", template };
}

/** The two settings after saving for the template, for this broadcast only, or going back to the template. */
export function nextResultSettings(
  cur: { templates: ResultMap; broadcasts: ResultMap },
  change: { apply: "template" | "broadcast" | "reset"; template: string; scopeKey: string; events: ResultEvent[] },
): { templates: ResultMap; broadcasts: ResultMap } {
  const templates = { ...cur.templates };
  const broadcasts = { ...cur.broadcasts };
  const events = parseResultEvents(change.events);
  if (change.apply === "template") {
    delete templates[change.template];
    templates[change.template] = events;
    const keys = Object.keys(templates);
    for (const k of keys.slice(0, Math.max(0, keys.length - MAX_TEMPLATES))) delete templates[k];
  } else if (change.apply === "broadcast") {
    delete broadcasts[change.scopeKey];          // re-added last: the newest choice is kept longest
    broadcasts[change.scopeKey] = events;
    const keys = Object.keys(broadcasts);
    for (const k of keys.slice(0, Math.max(0, keys.length - MAX_BROADCASTS))) delete broadcasts[k];
  } else {
    delete broadcasts[change.scopeKey];
  }
  return { templates, broadcasts };
}

/** Pure: who, of the people reached, did each event within the window after their own send. */
export function campaignResults(reached: Map<string, string>, events: ContactEvent[], choice: ResultChoice): CampaignResults {
  const chosen = choice.events;
  // event → person → source of their first qualifying event
  const did = new Map<string, Map<string, { at: number; source: string | null }>>();
  for (const e of events) {
    const sent = reached.get(e.phone10);
    if (!sent) continue;
    const s = Date.parse(sent), t = Date.parse(e.occurredAt);
    if (!(t > s && t <= s + WINDOW_MS)) continue;
    const people = did.get(e.event) ?? new Map();
    const cur = people.get(e.phone10);
    if (!cur || t < cur.at) people.set(e.phone10, { at: t, source: e.source });
    did.set(e.event, people);
  }
  const line = (event: string, label: string): ResultLine => {
    const people = did.get(event) ?? new Map();
    const src = new Map<string, number>();
    for (const { source } of people.values()) src.set(source ?? "Not known", (src.get(source ?? "Not known") ?? 0) + 1);
    const bySource = [...src].map(([source, n]) => ({ source, people: n }))
      .sort((a, b) => b.people - a.people || a.source.localeCompare(b.source));
    return { event, label, people: people.size, bySource };
  };
  return { reached: reached.size, windowDays: RESULT_WINDOW_DAYS, from: choice.from, template: choice.template, results: chosen.map(c => line(c.event, c.label)) };
}

/** Results for a broadcast's send log: this business's events in the window, then campaignResults. */
export async function loadCampaignResults(logRows: LogRow[], choice: ResultChoice): Promise<CampaignResults> {
  const reached = reachedAt(logRows);
  const chosen = choice.events;
  if (!reached.size || !chosen.length) return campaignResults(reached, [], choice);
  const times = [...reached.values()].map(Date.parse);
  const from = new Date(Math.min(...times)).toISOString();
  const to = new Date(Math.max(...times) + WINDOW_MS).toISOString();
  let rows: { phone10: string; event: string; occurred_at: string; source: string | null }[] = [];
  try {
    rows = await pageAll(() => {
      return ownRows(db().from("wa_contact_events").select("phone10, event, occurred_at, source"))
        .gt("occurred_at", from).lte("occurred_at", to).in("event", chosen.map(c => c.event)).order("id") as never;
    }, { label: "campaign_results" });
  } catch { rows = []; }   // table missing (0135 not applied) → no results yet
  return campaignResults(reached, rows.map(r => ({ phone10: r.phone10, event: r.event, occurredAt: r.occurred_at, source: r.source })), choice);
}

/** The two stored maps. Never throws: unreadable reads as empty. */
export async function readResultSettings(): Promise<{ templates: ResultMap; broadcasts: ResultMap }> {
  try {
    const [t, b] = await Promise.all([getSetting<unknown>(TEMPLATE_RESULTS_SETTING, {}), getSetting<unknown>(BROADCAST_RESULTS_SETTING, {})]);
    return { templates: parseResultMap(t), broadcasts: parseResultMap(b) };
  } catch { return { templates: {}, broadcasts: {} }; }
}

/** What this broadcast counts. Never throws: an unreadable setting reads as "not tracked", never breaks the page. */
export async function resultChoiceFor(scopeKey: string, template: string): Promise<ResultChoice> {
  const { templates, broadcasts } = await readResultSettings();
  return resolveResultChoice(template, scopeKey, templates, broadcasts);
}

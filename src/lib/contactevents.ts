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
export const RESULT_EVENTS_SETTING = "campaign_result_events";

export interface ContactEvent { phone10: string; event: string; occurredAt: string; source: string | null }
export interface ResultEvent { event: string; label: string }
export interface ResultLine { event: string; label: string; people: number; bySource: { source: string; people: number }[] }
export interface CampaignResults { reached: number; windowDays: number; chosen: boolean; results: ResultLine[] }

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

/** Pure: who, of the people reached, did each event within the window after their own send. */
export function campaignResults(reached: Map<string, string>, events: ContactEvent[], chosen: ResultEvent[]): CampaignResults {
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
  const results = chosen.length
    ? chosen.map(c => line(c.event, c.label))
    : [...did.keys()].map(k => line(k, humanize(k))).sort((a, b) => b.people - a.people || a.event.localeCompare(b.event)).slice(0, MAX_RESULTS);
  return { reached: reached.size, windowDays: RESULT_WINDOW_DAYS, chosen: chosen.length > 0, results };
}

/** Results for a broadcast's send log: this business's events in the window, then campaignResults. */
export async function loadCampaignResults(logRows: LogRow[], chosen: ResultEvent[]): Promise<CampaignResults> {
  const reached = reachedAt(logRows);
  if (!reached.size) return campaignResults(reached, [], chosen);
  const times = [...reached.values()].map(Date.parse);
  const from = new Date(Math.min(...times)).toISOString();
  const to = new Date(Math.max(...times) + WINDOW_MS).toISOString();
  let rows: { phone10: string; event: string; occurred_at: string; source: string | null }[] = [];
  try {
    rows = await pageAll(() => {
      let q = ownRows(db().from("wa_contact_events").select("phone10, event, occurred_at, source")).gt("occurred_at", from).lte("occurred_at", to);
      if (chosen.length) q = q.in("event", chosen.map(c => c.event));
      return q.order("id") as never;
    }, { label: "campaign_results" });
  } catch { rows = []; }   // table missing (0135 not applied) → no results yet
  return campaignResults(reached, rows.map(r => ({ phone10: r.phone10, event: r.event, occurredAt: r.occurred_at, source: r.source })), chosen);
}

/** This business's chosen results (setting), or [] for "every event". Never throws. */
export async function chosenResultEvents(): Promise<ResultEvent[]> {
  try { return parseResultEvents(await getSetting<unknown>(RESULT_EVENTS_SETTING, [])); }
  catch { return []; }   // an unreadable setting shows every event, never breaks the page
}

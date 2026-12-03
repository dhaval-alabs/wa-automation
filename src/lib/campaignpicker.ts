// The campaign picker in Live Chat and Contacts (4 Dec): the campaigns in play,
// not every campaign of the year. In play = sent something in the last 14 days,
// or someone is waiting for a reply to it. Waiting replies first, then the most
// recent send. Typing searches every campaign by name.
//
// One entry per thing a person thinks of as a campaign: a retry is its original
// (scopeFor opens them together), a recurring sender (fee reminders) is its one
// History entry.

import { db } from "./supabase";
import { ownRows } from "./tenantfilter";
import { pageAll } from "./pagedselect";
import { tenantCache } from "./tenantcache";
import { isRetrySeriesKey } from "./series";

const ACTIVE_DAYS = 14;
const LOOKBACK_DAYS = 30;          // a reply to a send up to a month old still counts as waiting
const MAX_LISTED = 30;
const last10 = (p: string) => String(p ?? "").replace(/\D/g, "").slice(-10);

export interface PickerCampaign { id: string; name: string; series: string | null }
export interface PickerOption { id: string; name: string; lastSentAt: string | null; waiting: number }

const seriesLabel = (key: string) => { const s = key.replace(/[-_]+/g, " ").trim(); return s ? s[0].toUpperCase() + s.slice(1) : key; };

/** Pure: the picker entry a campaign belongs to. */
export function optionIdFor(c: PickerCampaign, all: Map<string, PickerCampaign>): { id: string; name: string } {
  if (c.series && isRetrySeriesKey(c.series)) {
    const original = [...all.values()].find(x => x.series === c.series && !/ · retry$/.test(x.name)) ?? c;
    return { id: original.id, name: original.name.replace(/ · retry$/, "") };
  }
  if (c.series) return { id: `series:${c.series}`, name: seriesLabel(c.series) };
  return { id: c.id, name: c.name };
}

/** Pure: the active list from recent sends and the chats waiting for a reply. */
export function buildActiveList(
  sends: { campaign_id: string | null; phone: string; sent_at: string | null; status: string }[],
  camps: Map<string, PickerCampaign>,
  waitingChats: { phone: string; last_inbound_at: string | null }[],
  now = Date.now(),
): PickerOption[] {
  const opts = new Map<string, { name: string; lastSentAt: string | null; reach: Map<string, string> }>();
  for (const s of sends) {
    if (!s.campaign_id || !s.sent_at || !["sent", "delivered", "read"].includes(s.status)) continue;
    const c = camps.get(s.campaign_id);
    if (!c) continue;
    const o = optionIdFor(c, camps);
    const cur = opts.get(o.id) ?? { name: o.name, lastSentAt: null, reach: new Map<string, string>() };
    if (!cur.lastSentAt || s.sent_at > cur.lastSentAt) cur.lastSentAt = s.sent_at;
    const k = last10(s.phone);
    const r = cur.reach.get(k);
    if (!r || s.sent_at < r) cur.reach.set(k, s.sent_at);
    opts.set(o.id, cur);
  }
  const activeSince = new Date(now - ACTIVE_DAYS * 86_400_000).toISOString();
  const out: PickerOption[] = [];
  for (const [id, o] of opts) {
    const waiting = waitingChats.filter(w => { const r = o.reach.get(last10(w.phone)); return !!r && !!w.last_inbound_at && w.last_inbound_at > r; }).length;
    if (waiting === 0 && (!o.lastSentAt || o.lastSentAt < activeSince)) continue;
    out.push({ id, name: o.name, lastSentAt: o.lastSentAt, waiting });
  }
  return out.sort((a, b) => b.waiting - a.waiting || (b.lastSentAt ?? "").localeCompare(a.lastSentAt ?? "")).slice(0, MAX_LISTED);
}

async function allCampaigns(): Promise<Map<string, PickerCampaign>> {
  const rows = await pageAll<{ id: string; name: string | null; template_name: string; series: string | null }>(
    () => ownRows(db().from("wa_campaigns").select("id, name, template_name, series")).is("deleted_at", null).order("id") as never,
    { label: "picker_campaigns" });
  return new Map(rows.map(r => [r.id, { id: r.id, name: r.name || r.template_name, series: r.series ?? null }]));
}

const activeCache = tenantCache<PickerOption[]>(60_000);

/** The campaigns in play for this business. Kept a minute. */
export async function activeCampaigns(now = Date.now()): Promise<PickerOption[]> {
  const hit = activeCache.get();
  if (hit) return hit;
  const since = new Date(now - LOOKBACK_DAYS * 86_400_000).toISOString();
  const [camps, sends, waiting] = await Promise.all([
    allCampaigns(),
    pageAll<{ campaign_id: string | null; phone: string; sent_at: string | null; status: string }>(
      () => ownRows(db().from("wa_send_log").select("campaign_id, phone, sent_at, status")).gte("sent_at", since).order("id") as never,
      { cap: 200_000, label: "picker_sends" }),
    pageAll<{ phone: string; last_inbound_at: string | null }>(
      () => ownRows(db().from("wa_conversations").select("phone, last_inbound_at")).eq("needs_reply", true).order("id") as never,
      { label: "picker_waiting" }),
  ]);
  return activeCache.set(buildActiveList(sends, camps, waiting, now));
}

/** Every campaign whose name matches, one entry each, newest first. */
export async function searchCampaigns(q: string): Promise<PickerOption[]> {
  const term = q.trim().slice(0, 60);
  if (!term) return [];
  const camps = await allCampaigns();
  const { data } = await ownRows(db().from("wa_campaigns").select("id, created_at, sent_at"))
    .is("deleted_at", null).ilike("name", `%${term.replace(/[%_]/g, m => `\\${m}`)}%`).order("created_at", { ascending: false }).limit(60);
  const seen = new Set<string>();
  const out: PickerOption[] = [];
  for (const r of (data ?? []) as { id: string; created_at: string; sent_at: string | null }[]) {
    const c = camps.get(r.id);
    if (!c) continue;
    const o = optionIdFor(c, camps);
    if (seen.has(o.id)) continue;
    seen.add(o.id);
    out.push({ id: o.id, name: o.name, lastSentAt: r.sent_at ?? r.created_at, waiting: 0 });
    if (out.length >= 20) break;
  }
  return out;
}

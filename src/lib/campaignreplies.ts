// What people replied to a campaign (4 Dec): each person's first message after
// the campaign reached them, within a week, and whether it was a button they
// tapped (a tap arrives as the button's text) or something they typed.

import { db } from "./supabase";
import { ownRows } from "./tenantfilter";
import { pageAll, idChunks } from "./pagedselect";
import { tenantCache } from "./tenantcache";
import { scopeFor } from "./campaignscope";
import { campaignReach, conversationLite } from "./campaignfilter";
import { templateQuickReplies } from "./whatsapp";
import { credsFor } from "./channels";
import { matchTap, normaliseTap } from "./rnrtaps";

const WINDOW_MS = 7 * 86_400_000;
const MAX_LISTED = 300;
const last10 = (p: string) => String(p ?? "").replace(/\D/g, "").slice(-10);

export interface CampaignReply { conversationId: string; phone: string; name: string; text: string; at: string; tapped: boolean }
export interface CampaignReplies { reached: number; replied: number; taps: { label: string; count: number }[]; replies: CampaignReply[] }

/** Pure: per person, the first message within the week after the campaign reached them. */
export function firstReplies(
  msgs: { conversation_id: string; body: string; created_at: string }[],
  people: Map<string, { phone: string; name: string }>,
  reach: Map<string, string>,          // last10 → first reached
  buttons: Set<string>,                // normalised button labels
): CampaignReply[] {
  const out = new Map<string, CampaignReply>();
  for (const m of [...msgs].sort((a, b) => a.created_at.localeCompare(b.created_at))) {
    const p = people.get(m.conversation_id);
    if (!p || out.has(m.conversation_id)) continue;
    const sent = reach.get(last10(p.phone));
    if (!sent) continue;
    const t = Date.parse(m.created_at), s = Date.parse(sent);
    if (!(t > s && t <= s + WINDOW_MS)) continue;
    const text = String(m.body ?? "").trim();
    out.set(m.conversation_id, { conversationId: m.conversation_id, phone: p.phone, name: p.name, text, at: m.created_at, tapped: buttons.has(normaliseTap(text)) || !!matchTap(text) });
  }
  return [...out.values()].sort((a, b) => b.at.localeCompare(a.at));
}

/** Pure: how many tapped each button, most first. */
export function tapCounts(replies: CampaignReply[]): { label: string; count: number }[] {
  const m = new Map<string, number>();
  for (const r of replies) if (r.tapped) m.set(r.text, (m.get(r.text) ?? 0) + 1);
  return [...m].map(([label, count]) => ({ label, count })).sort((a, b) => b.count - a.count || a.label.localeCompare(b.label));
}

const repliesCache = tenantCache<Map<string, CampaignReplies>>(60_000);

/** A campaign's replies, for its page. Inside this business; kept a minute. */
export async function campaignReplies(ref: string): Promise<CampaignReplies> {
  const map = repliesCache.get() ?? repliesCache.set(new Map());
  const hit = map.get(ref);
  if (hit) return hit;
  const empty: CampaignReplies = { reached: 0, replied: 0, taps: [], replies: [] };
  const scope = await scopeFor(ref);
  if (!scope) return empty;
  const reachFull = await campaignReach(ref);
  const reach = new Map([...reachFull].map(([p, at]) => [last10(p), at]));
  if (!reach.size) return empty;

  // Chats that heard from the person after the campaign reached them.
  const lite = (await conversationLite()).filter(c => {
    const s = reach.get(last10(c.phone));
    return !!s && !!c.last_inbound_at && c.last_inbound_at > s;
  });
  const people = new Map<string, { phone: string; name: string }>();
  for (const part of idChunks(lite.map(c => c.id))) {
    const { data } = await ownRows(db().from("wa_conversations").select("id, phone, name")).in("id", part);
    for (const r of (data ?? []) as { id: string; phone: string; name: string | null }[]) people.set(r.id, { phone: r.phone, name: r.name ?? "" });
  }
  const since = [...reach.values()].sort()[0];
  const msgs: { conversation_id: string; body: string; created_at: string }[] = [];
  for (const part of idChunks([...people.keys()])) {
    msgs.push(...await pageAll<{ conversation_id: string; body: string; created_at: string }>(
      () => ownRows(db().from("wa_conv_messages").select("conversation_id, body, created_at")).in("conversation_id", part).eq("role", "user").gte("created_at", since).order("id") as never,
      { cap: 100_000, label: "campaign_replies" }));
  }

  // The campaign's own buttons: a reply with exactly a button's text was a tap.
  const buttons = new Set<string>();
  const { data: camps } = await ownRows(db().from("wa_campaigns").select("template_name, channel_id")).in("id", scope.ids.slice(0, 100));
  for (const c of (camps ?? []) as { template_name: string; channel_id: string | null }[]) {
    const creds = await credsFor(c.channel_id ?? null).catch(() => undefined);
    for (const b of await templateQuickReplies(c.template_name, creds)) buttons.add(normaliseTap(b));
  }

  const replies = firstReplies(msgs, people, reach, buttons);
  const result: CampaignReplies = { reached: reach.size, replied: replies.length, taps: tapCounts(replies), replies: replies.slice(0, MAX_LISTED) };
  map.set(ref, result);
  return result;
}

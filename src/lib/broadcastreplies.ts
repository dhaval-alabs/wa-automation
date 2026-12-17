// The "Broadcast replies" view in Live Chat: people who received a broadcast and
// wrote to us after it (4 Dec).
//
// It first shipped as "every chat on a shared number", so an ad lead who wrote
// to PPC SM with no broadcast anywhere showed up in it. A broadcast here is a
// campaign someone sent, not a rule's automatic message (reminders,
// confirmations), and only one that went out (sent, delivered or read).

import { db } from "./supabase";
import { ownRows } from "./tenantfilter";
import { pageAll } from "./pagedselect";
import { tenantCache } from "./tenantcache";
import { listConversationsInboundSince, conversationActivityAt, type Conversation, type ConvStatus } from "./store";

export const BROADCAST_REPLY_DAYS = 60;
const RULE_PREFIX = "API rule:";
// Who got a broadcast, kept per business for two minutes: Live Chat refreshes
// every 10 seconds and this reads every send of the last 60 days.
const firstSentCache = tenantCache<Map<string, string>>(120_000);
const last10 = (p: string) => String(p ?? "").replace(/\D/g, "").slice(-10);

/** Pure: each person's first broadcast that went out, by last ten digits. */
export function firstBroadcastSends(
  rows: { phone: string; campaign_id: string; status: string; sent_at: string | null }[],
  ruleCampaigns: Set<string>,
): Map<string, string> {
  const out = new Map<string, string>();
  for (const r of rows) {
    if (!r.sent_at || ruleCampaigns.has(r.campaign_id) || !["sent", "delivered", "read"].includes(r.status)) continue;
    const k = last10(r.phone);
    if (k.length !== 10) continue;
    const cur = out.get(k);
    if (!cur || Date.parse(r.sent_at) < Date.parse(cur)) out.set(k, r.sent_at);
  }
  return out;
}

/** Pure: did they get a broadcast, and write to us after it? */
export function isBroadcastReply(conv: { phone: string; lastInboundAt: string | null }, firstSent: Map<string, string>): boolean {
  const sent = firstSent.get(last10(conv.phone));
  if (!sent || !conv.lastInboundAt) return false;
  return Date.parse(conv.lastInboundAt) > Date.parse(sent);
}

/** The Broadcast replies view: newest activity first, at most `limit`. */
export async function broadcastReplyConversations(opts: {
  channelIds: string[] | null; status?: ConvStatus | null; only?: "needs_reply" | "escalated" | "bot_off" | "ai_replied" | null; limit?: number;
}): Promise<Conversation[]> {
  const since = new Date(Date.now() - BROADCAST_REPLY_DAYS * 86_400_000).toISOString();
  let firstSent = firstSentCache.get();
  if (!firstSent) {
    const [logs, rules] = await Promise.all([
      pageAll<{ phone: string; campaign_id: string; status: string; sent_at: string | null }>(
        () => ownRows(db().from("wa_send_log").select("phone, campaign_id, status, sent_at")).gte("sent_at", since).order("id") as never,
        { cap: 100_000, label: "broadcast_reply_sends" }),
      ownRows(db().from("wa_campaigns").select("id")).like("name", `${RULE_PREFIX}%`),
    ]);
    const ruleIds = new Set(((rules.data ?? []) as { id: string }[]).map(r => r.id));
    firstSent = firstSentCache.set(firstBroadcastSends(logs, ruleIds));
  }
  if (!firstSent.size) return [];
  const convs = await listConversationsInboundSince({ since, channelIds: opts.channelIds, status: opts.status, only: opts.only });
  return convs.filter(c => isBroadcastReply(c, firstSent))
    .sort((a, b) => conversationActivityAt(b) - conversationActivityAt(a))
    .slice(0, opts.limit ?? 150);
}

// AI follow-ups — re-engage a lead who went quiet. When WE sent the last message
// (often a question the customer never answered) and the chat has been silent for
// a configured delay, a cron-driven sweep composes ONE short, context-aware AI
// nudge (composeFollowup — grounding-firewalled, no new facts) and sends it on the
// chat's OWN channel. Critically it only fires INSIDE the 24h messaging window:
// free-form sends are blocked after it on WhatsApp/Instagram/Messenger (a top Meta
// ban trigger), so we never even try once the window has closed.
//
// Guardrails: stops the instant the lead replies (touchInbound resets the counter)
// or a human takes over (bot_enabled off / status paused), respects opt-outs, never
// fires more than AI_FOLLOWUP_MAX_ATTEMPTS times per silent stretch, and yields the
// thread to any flow session or active drip that already owns it.
//
// Zero-config across whatsapp / instagram / messenger / webchat. Tunables (env):
//   AI_FOLLOWUP_ENABLED        — "false" disables the feature (default on)
//   AI_FOLLOWUP_DELAY_MINUTES  — quiet time before a nudge (default 60)
//   AI_FOLLOWUP_MAX_ATTEMPTS   — nudges per silent stretch (default 1)

import { resumedQuiet } from "./botresume";
import { db } from "./supabase";
import { ownRows } from "./tenantfilter";
import { pageAll } from "./pagedselect";
import { getChannel, noAutomation, type Channel } from "./channels";
import { getConvHistory, optoutSet, touchOutbound, appendConvMessage, type ConvPlatform } from "./store";
import { composeFollowup } from "./llm";
import { sendText } from "./whatsapp";
import { sendIgMessage } from "./instagram";
import { sendFbMessage } from "./messenger";
import { pushWaActivity } from "./leadsquared";
import { hasActiveEnrollment } from "./sequences";
import { isAiEnabled } from "./messaging-settings";

// A margin under 24h so a send never RACES the window closing between this check
// and the actual API call (mirrors drainFlowReminders' 23.5h guard).
const SAFE_WINDOW_MS = 23.5 * 3600_000;
const last10 = (p: string) => (p || "").replace(/\D/g, "").slice(-10);

export async function drainAiFollowups(max = 50): Promise<number> {
  if (process.env.AI_FOLLOWUP_ENABLED === "false") return 0;
  if (process.env.LLM_BOT_ENABLED === "false") return 0;   // global kill switch
  if (!(await isAiEnabled())) return 0;                    // Settings → AI auto-replies OFF
  const delayMinutes = Math.max(5, parseInt(process.env.AI_FOLLOWUP_DELAY_MINUTES ?? "", 10) || 60);
  const maxAttempts  = Math.max(1, parseInt(process.env.AI_FOLLOWUP_MAX_ATTEMPTS  ?? "", 10) || 1);

  const now = Date.now();
  const idleCutoff  = new Date(now - delayMinutes * 60_000).toISOString();   // bot has been silent for ≥ delay
  const windowStart = new Date(now - SAFE_WINDOW_MS).toISOString();          // last inbound still safely inside 24h

  // Candidates: bot on, not paused, the bot spoke last, quiet long enough, the
  // customer's last inbound is still inside the window, under the attempt cap.
  // (escalated chats still get the bot — only a human takeover flips bot_enabled off.)
  // ownRows: the cron's company pass is unconfined; without it this took every
  // business's due work as the company's (store.ts getDueScheduledCampaigns).
  const { data } = await ownRows(db().from("wa_conversations").select("*"))
    .in("status", ["active", "escalated"]).eq("bot_enabled", true)
    .not("last_outbound_at", "is", null).not("last_inbound_at", "is", null)
    .lte("last_outbound_at", idleCutoff)
    .gte("last_inbound_at", windowStart)
    .lt("followup_count", maxAttempts)
    .order("last_outbound_at", { ascending: true }).limit(200);

  const rows = (data ?? []) as Record<string, unknown>[];
  if (!rows.length) return 0;

  // One read each: the opt-out set, and the conversations a flow is mid-way through
  // (let flows + their own reminders own those threads, never double-nudge them).
  // Unreadable opt-out list → nudge nobody this tick (audit WABA-005).
  const optouts = await optoutSet().catch(() => null);
  if (!optouts) return 0;
  // Paged: one read stops at 1,000 sessions, and a lead past that point looked
  // "not in a flow" and was nudged on top of the flow's own messages.
  const fs = await pageAll<{ conversation_id: string }>(
    () => db().from("wa_flow_sessions").select("conversation_id").order("conversation_id") as never,
    { label: "flow_sessions" },
  ).catch(() => []);
  const inFlow = new Set((fs ?? []).map(r => (r as Record<string, unknown>).conversation_id as string));

  let sent = 0;
  for (const r of rows) {
    if (sent >= max) break;
    const id = r.id as string;
    const phone = r.phone as string;
    const platform = (r.platform as ConvPlatform) ?? "whatsapp";
    const li = r.last_inbound_at as string | null;
    const lo = r.last_outbound_at as string | null;
    const origFu = (r.last_followup_at as string | null) ?? null;
    const attempts = (r.followup_count as number) ?? 0;

    // Genuinely awaiting THEIR reply: the bot's message is the most recent one.
    if (!phone || !li || !lo || new Date(li) >= new Date(lo)) continue;
    // Space nudges by `delay` from the most recent of (our reply, our last nudge).
    // This also closes the race where a concurrent tick just claimed the row: it
    // stamped last_followup_at = now, so the anchor is now and we skip it here.
    const anchor = origFu && new Date(origFu) > new Date(lo) ? origFu : lo;
    if (now - new Date(anchor).getTime() < delayMinutes * 60_000) continue;
    if (platform === "whatsapp" && optouts.has(last10(phone))) continue;   // opt-out (WhatsApp is phone-keyed)
    if (inFlow.has(id)) continue;                                          // a flow owns this thread
    if (resumedQuiet(r as { bot_resumed_at?: string | null; last_inbound_at?: string | null })) continue;   // bot came back by itself: it answers, never nudges first
    if (await hasActiveEnrollment(phone).catch(() => false)) continue;     // a drip/inactivity sequence owns it

    // Atomic claim BEFORE the (slow) compose: compare-and-swap the attempt counter so
    // two overlapping cron ticks (1-min Vercel cron + GitHub */5 pinger) can NEVER
    // double-send. Whoever still sees this exact count wins; the loser matches nothing.
    // A customer reply resets followup_count to 0 (touchInbound), so a stale claim that
    // lands after they replied also fails here.
    const claim = await db().from("wa_conversations")
      .update({ followup_count: attempts + 1, last_followup_at: new Date().toISOString() })
      .eq("id", id).eq("followup_count", attempts).eq("bot_enabled", true)
      .select("id");
    if (!claim.data?.length) continue;

    // release() undoes ONLY this tick's own claim: the followup_count == attempts+1
    // guard means that if the customer replied mid-compose (touchInbound reset the
    // count to 0), the predicate matches nothing and the reset is preserved.
    const release = () => db().from("wa_conversations")
      .update({ followup_count: attempts, last_followup_at: origFu })
      .eq("id", id).eq("followup_count", attempts + 1).then(() => {}, () => {});

    try {
      const channel: Channel | undefined = r.channel_id ? (await getChannel(r.channel_id as string)) ?? undefined : undefined;
      // Counselor 1:1 line: never nudge — release the claim so the counter is
      // restored and this conversation is simply left alone.
      if (noAutomation(channel)) { await release(); continue; }
      const history = await getConvHistory(id, 16);
      const nudge = await composeFollowup(history, { agentName: channel?.name ?? null });
      // Nothing safe to say (AI busy, or every claim was stripped) — release the
      // claim so a later tick can retry; don't burn an attempt on a no-op.
      if (!nudge?.text) { await release(); continue; }

      // composeFollowup is a slow model call — RE-CONFIRM the stop conditions
      // atomically before sending: proceed only if the customer hasn't replied
      // (last_inbound_at unchanged) AND no human took over (bot still on, not paused)
      // AND our claim still stands. A reply resets followup_count via touchInbound, so
      // the predicate then matches nothing and we skip the now-stale nudge.
      const ok = await db().from("wa_conversations")
        .update({ last_followup_at: new Date().toISOString() })
        .eq("id", id).eq("bot_enabled", true).in("status", ["active", "escalated"])
        .eq("last_inbound_at", li).eq("followup_count", attempts + 1)
        .select("id");
      if (!ok.data?.length) { await release(); continue; }

      const res = await deliver(platform, phone, nudge.text, channel, li);
      if (!res.ok) { await release(); continue; }   // window slammed shut / API error → retry later

      await appendConvMessage({
        conversationId: id, role: "assistant", body: nudge.text, metaId: res.metaId, source: "bot", channelId: channel?.id ?? null,
        groundingDeferred: nudge.groundingActions.some(a => a.disposition === "defer"),
        groundingStripped: nudge.groundingActions,
      }).catch(() => undefined);
      await touchOutbound(id, nudge.text).catch(() => undefined);
      if (platform === "whatsapp") void pushWaActivity({ phone, direction: "outbound", body: nudge.text, via: "bot" });
      sent++;
    } catch (e) {
      console.error("[followups] drain", id, e);
      await release();
    }
  }
  return sent;
}

// Send the nudge on the chat's own channel, passing the REAL lastInboundAt so each
// channel's 24h-window gate is honestly enforced (NOT now() like the flow senders,
// which run right after an inbound). Web-chat has no push API — the caller appends
// the assistant message and the widget's poll serves it on the next tick.
async function deliver(
  platform: ConvPlatform, phone: string, text: string, channel: Channel | undefined, lastInboundAt: string | null,
): Promise<{ ok: boolean; metaId?: string | null }> {
  if (platform === "whatsapp") {
    // sendText has NO window gate of its own, and the SQL windowStart snapshot can go
    // stale during a long tick — re-check at send time so a free-form WhatsApp message
    // can never be pushed past the window (mirrors flowengine.ts drainFlowReminders).
    if (!lastInboundAt || Date.now() - new Date(lastInboundAt).getTime() > SAFE_WINDOW_MS) return { ok: false };
    const r = await sendText(phone, text, channel);
    return { ok: !r.error, metaId: r.id };
  }
  if (platform === "instagram") {
    if (!channel?.igUserId) return { ok: false };
    const r = await sendIgMessage({ igUserId: channel.igUserId, token: channel.token }, phone, text, { lastInboundAt });
    return { ok: !!r.ok, metaId: r.messageId };
  }
  if (platform === "messenger") {
    if (!channel?.pageId) return { ok: false };
    const r = await sendFbMessage({ pageId: channel.pageId, token: channel.token }, phone, text, { lastInboundAt });
    return { ok: !!r.ok, metaId: r.messageId };
  }
  return { ok: true };   // webchat — delivery is the caller's appendConvMessage
}

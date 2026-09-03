export const maxDuration = 300;
import { NextResponse } from "next/server";
import { cronOk } from "@/lib/apiauth";
import { getDueScheduledCampaigns, campaignsWithPending, conversationsAwaitingReply, reflagReply, pruneEphemeral, setSetting } from "@/lib/store";
import { fireScheduledCampaign, drainQueue, drainAutoSends } from "@/lib/campaign";
import { drainRuleSends } from "@/lib/apirules";
import { drainFlowReminders } from "@/lib/flowengine";
import { drainAdRules } from "@/lib/adrules";
import { drainSequences, drainInactiveLeads } from "@/lib/sequences";
import { drainAiFollowups } from "@/lib/followups";
import { drainCrmSync, crmSyncStats, flushCrmSessions } from "@/lib/leadsquared";
import { drainCrmOwnerSync } from "@/lib/handover";
import { drainAdsSnapshot } from "@/lib/adsarchive";
import { drainHealthAlerts } from "@/lib/health";
import { drainEscalationSweep } from "@/lib/escalations";
import { drainAbandonedCarts } from "@/lib/commerce";
import { refreshDueUrlDocuments } from "@/lib/kb";
import { drainIgTokenRefresh } from "@/lib/igtokens";
import { respondToConversation } from "@/lib/assistant";

// Vercel Cron invokes paths with a GET and an "Authorization: Bearer <CRON_SECRET>"
// header (set automatically from the CRON_SECRET env var) — which cronOk already
// accepts. So GET just delegates to the same work POST does, letting Vercel Cron
// (vercel.json, every minute) drive tight flow reminders reliably, while the
// GitHub Actions */5 pinger stays as a backup. All work is idempotent.
export async function GET(req: Request) {
  return POST(req);
}

// POST /api/cron/process-queue — run on a schedule (every minute via Vercel Cron).
// 1) fire due scheduled campaigns, 2) drain pending queues, 3) drain auto-sends.
export async function POST(req: Request) {
  if (!cronOk(req)) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const startedAt = Date.now();
  // Liveness heartbeat — the health card flags "cron stalled" when this goes stale.
  void setSetting("cron_last_tick", new Date().toISOString()).catch(() => undefined);
  const DEADLINE = 45_000;

  try {
    let scheduledFired = 0;
    for (const c of await getDueScheduledCampaigns(25)) {
      if (Date.now() - startedAt > DEADLINE) break;
      try { await fireScheduledCampaign(c); scheduledFired++; } catch (e) { console.error("[cron] fire", c.id, e); }
    }

    let sent = 0, queuesDrained = 0;
    for (const id of await campaignsWithPending()) {
      if (Date.now() - startedAt > DEADLINE) break;
      try { const r = await drainQueue(id); sent += r.sentNow; queuesDrained++; } catch (e) { console.error("[cron] drain", id, e); }
    }

    let autoSends = { sent: 0, failed: 0 };
    if (Date.now() - startedAt < DEADLINE) {
      try { autoSends = await drainAutoSends(); } catch (e) { console.error("[cron] autosends", e); }
    }

    // API broadcasting rules — due rule-sends (delay/window elapsed).
    let ruleSends = { sent: 0, failed: 0, skipped: 0 };
    if (Date.now() - startedAt < DEADLINE) {
      try { ruleSends = await drainRuleSends(); } catch (e) { console.error("[cron] rulesends", e); }
    }

    // Flow no-reply reminders (waiting blocks with a reminder configured).
    let flowReminders = 0;
    if (Date.now() - startedAt < DEADLINE) {
      try { flowReminders = await drainFlowReminders(); } catch (e) { console.error("[cron] flowreminders", e); }
    }

    // Automated ad rules — budget/lead guardians against live insights.
    let adRules = { checked: 0, triggered: 0 };
    if (Date.now() - startedAt < DEADLINE) {
      try { adRules = await drainAdRules(); } catch (e) { console.error("[cron] adrules", e); }
    }

    // Abandoned carts → enroll into the cart-recovery sequence (before draining).
    let cartRecoveries = 0;
    if (Date.now() - startedAt < DEADLINE) {
      try { cartRecoveries = await drainAbandonedCarts(60); } catch (e) { console.error("[cron] cartrecovery", e); }
    }

    // Inactivity re-engagement → enroll conversations that have gone quiet into
    // the "inactivity" nudge sequence (before draining, so a 0-delay first step
    // can fire on this same tick).
    let inactiveNudges = 0;
    if (Date.now() - startedAt < DEADLINE) {
      try { inactiveNudges = await drainInactiveLeads(100); } catch (e) { console.error("[cron] inactivity", e); }
    }

    // Drip sequences — advance due enrollments one step (follow-ups, cart recovery).
    let sequences = 0;
    if (Date.now() - startedAt < DEADLINE) {
      try { sequences = await drainSequences(100); } catch (e) { console.error("[cron] sequences", e); }
    }

    // AI follow-ups — re-engage chats that have gone quiet (the bot spoke last and
    // the customer never replied) with ONE short, context-aware AI nudge, INSIDE the
    // 24h window only. All channels; stops on reply / human takeover / opt-out.
    let aiFollowups = 0;
    if (Date.now() - startedAt < DEADLINE) {
      try { aiFollowups = await drainAiFollowups(50); } catch (e) { console.error("[cron] aifollowups", e); }
    }

    // Fallback: AI replies whose fire-and-forget job was dropped OR died mid-flight
    // (e.g. a slow voice transcription + reply that timed out the webhook function,
    // leaving needs_reply cleared by the claim but no reply ever sent). The
    // awaiting-reply sweep catches both; reflag each so respondToConversation can
    // re-claim it (the live claim already cleared needs_reply on the stuck ones).
    let aiReplies = 0;
    if (process.env.LLM_BOT_ENABLED !== "false") {
      for (const c of await conversationsAwaitingReply(20)) {
        if (Date.now() - startedAt > DEADLINE) break;
        try {
          await reflagReply(c.id);
          const r = await respondToConversation(c.id);
          if (r.outcome === "sent" || r.outcome === "escalated") aiReplies++;
        } catch (e) { console.error("[cron] aiReply", c.id, e); }
      }
    }

    // Knowledge-base auto-sync: re-crawl a few URL docs that are due (re-embeds
    // only when the page changed) so the KB tracks the org's source pages.
    let kbSync = { checked: 0, updated: 0, unchanged: 0, failed: 0 };
    if (Date.now() - startedAt < DEADLINE) {
      try { kbSync = await refreshDueUrlDocuments({ olderThanHours: 6, max: 3 }); } catch (e) { console.error("[cron] kbsync", e); }
    }

    // Instagram token upkeep. A long-lived IG token lasts 60 days and dies
    // invisibly — the channel still reads active while inbound stops — so this
    // extends each one. Self-gated to once a day per channel; the per-minute
    // schedule is not what paces it.
    let igTokens = { checked: 0, refreshed: 0, failed: 0 };
    if (Date.now() - startedAt < DEADLINE) {
      try { igTokens = await drainIgTokenRefresh(); } catch (e) { console.error("[cron] igtokens", e); }
    }

    // CRM sync queue — replay LeadSquared pushes that failed retriably (outage,
    // rate limit, expired key) and pace campaign-blast timeline records.
    let crmSync = { replayed: 0, deferred: 0, dead: 0, pending: 0, deadTotal: 0 };
    if (Date.now() - startedAt < DEADLINE) {
      try {
        const r = await drainCrmSync(100, startedAt + DEADLINE);
        const stats = await crmSyncStats();   // backlog visibility — dead rows must not be invisible
        crmSync = { ...r, pending: stats.pending, deadTotal: stats.dead };
      } catch (e) { console.error("[cron] crmsync", e); }
    }

    // CRM session batching — combine each lead's buffered WhatsApp/chat messages
    // into ONE LeadSquared activity once the conversation has gone quiet, instead
    // of one timeline entry per message.
    let crmSessions = { flushed: 0, deferred: 0 };
    if (Date.now() - startedAt < DEADLINE) {
      try { crmSessions = await flushCrmSessions(100, startedAt + DEADLINE); } catch (e) { console.error("[cron] crmsessions", e); }
    }

    // LeadSquared ownership sweep — mirror who owns each lead in the CRM onto
    // the number that carries it here, so a sales → ops hand-off in LSQ lands in
    // the portal even when nobody configured the LSQ automation webhook. Reads
    // only; writes nothing unless an owner actually changed. Self-throttled to
    // every 10 minutes on a rolling cursor, and OFF until switched on in
    // Settings — it moves conversations between teams' inboxes.
    let crmOwners = { ran: false, checked: 0, moved: 0 } as Awaited<ReturnType<typeof drainCrmOwnerSync>>;
    if (Date.now() - startedAt < DEADLINE) {
      try { crmOwners = await drainCrmOwnerSync(15); } catch (e) { console.error("[cron] crmowners", e); }
    }

    // Ad archive — copy Meta's daily ad insights into our own table, so the
    // history survives Meta's 37-month cliff, auto-archiving, and a campaign
    // deleted in Ads Manager. Self-throttled to every 6 hours over a trailing
    // 28-day window (Meta restates attribution for weeks), and OFF until
    // switched on in the Ads tab.
    let adsArchive = { ran: false, stored: 0 } as Awaited<ReturnType<typeof drainAdsSnapshot>>;
    if (Date.now() - startedAt < DEADLINE) {
      try { adsArchive = await drainAdsSnapshot(); } catch (e) { console.error("[cron] adsarchive", e); }
    }

    // Hourly health sweep — Meta token/webhook-subscription checks + CRM backlog;
    // WhatsApps NEW failures to the configured alert phone (state transitions only).
    let health = { checked: false, alerts: 0, failing: 0 };
    if (Date.now() - startedAt < DEADLINE) {
      try { health = await drainHealthAlerts(); } catch (e) { console.error("[cron] health", e); }
    }

    // Monthly inbox hygiene — chats left escalated for 30+ days go back to
    // active with the bot re-enabled, so the Escalated queue reflects what
    // actually needs a human. Self-throttled to ~once every 30 days.
    let escalationSweep: { ran: boolean; reset: number; reason?: string } = { ran: false, reset: 0 };
    if (Date.now() - startedAt < DEADLINE) {
      try { escalationSweep = await drainEscalationSweep(); } catch (e) { console.error("[cron] escalationsweep", e); }
    }

    // Housekeeping: prune expired dedup + login-throttle rows (unbounded growth).
    try { await pruneEphemeral(); } catch (e) { console.error("[cron] prune", e); }

    return NextResponse.json({ scheduledFired, queuesDrained, sent, autoSends, ruleSends, flowReminders, adRules, cartRecoveries, inactiveNudges, sequences, aiFollowups, aiReplies, kbSync, igTokens, crmSync, crmSessions, crmOwners, adsArchive, health, escalationSweep });
  } catch (err) {
    return NextResponse.json({ error: String(err) }, { status: 500 });
  }
}

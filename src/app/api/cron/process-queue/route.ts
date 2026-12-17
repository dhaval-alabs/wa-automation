export const maxDuration = 300;
import { COMPANY_TENANT_ID } from "@/lib/tenant";
import { entitlementsFor, type Feature } from "@/lib/entitlements";
import { NextResponse, after } from "next/server";
import { stepClock, slowestSteps, slowTick } from "@/lib/cronclock";
import { cronOk } from "@/lib/apiauth";
import { runStorageHousekeeping } from "@/lib/retention";
import { getDueScheduledCampaigns, campaignsWithPending, conversationsAwaitingReply, reflagReply, pruneEphemeral } from "@/lib/store";
import { fireScheduledCampaign, drainQueue, drainAutoSends } from "@/lib/campaign";
import { drainRuleSends } from "@/lib/apirules";
import { drainFlowReminders } from "@/lib/flowengine";
import { drainAdRules } from "@/lib/adrules";
import { drainSequences, drainInactiveLeads } from "@/lib/sequences";
import { drainAiFollowups } from "@/lib/followups";
import { drainCrmSync, crmSyncStats, flushCrmSessions } from "@/lib/leadsquared";
import { runStagePoll } from "@/lib/stagepoll";
import { runCrmStageResults } from "@/lib/crmstageresults";
import { drainCrmOwnerSync } from "@/lib/handover";
import { drainAdsSnapshot } from "@/lib/adsarchive";
import { drainHealthAlerts } from "@/lib/health";
import { advanceBilling } from "@/lib/billingsweep";
import { drainEscalationSweep } from "@/lib/escalations";
import { drainBotResume } from "@/lib/botresume";
import { drainDailyDigest } from "@/lib/digest";
import { drainAbandonedCarts } from "@/lib/commerce";
import { drainSheetRows } from "@/lib/integrations/google/sheetwatch";
import { refreshDueUrlDocuments } from "@/lib/kb";
import { drainIgTokenRefresh } from "@/lib/igtokens";
import { respondToConversation } from "@/lib/assistant";
import { answerUnanswered, SETTLE_MS } from "@/lib/replybackstop";
import { withTenantIfEnabled } from "@/lib/tenantcontext";
import { setPlatformSetting } from "@/lib/platformsettings";
import { mergePasses, sendingTenants } from "@/lib/cronpasses";

// Called with "Authorization: Bearer <CRON_SECRET>" by an outside pinger, GET or
// POST. Mindbird runs on a Vercel Hobby project (Dec 2026), which refuses any
// vercel.json cron that runs more than once a day (vercel-hobby-cron.test.ts),
// so an every-minute external pinger (cron-job.org or a Cloudflare cron
// Worker) drives it, with the GitHub Actions */5 pinger as a backup. Each run
// sends at most WA_SEND_CHUNK per campaign, so the cadence sets broadcast speed.
// All work is idempotent (atomic claims): overlapping pingers are safe.
export async function GET(req: Request) {
  return POST(req);
}

// POST /api/cron/process-queue — run on a schedule (every minute by the outside pinger).
// 1) fire due scheduled campaigns, 2) drain pending queues, 3) drain auto-sends.
// One tenant's worth of scheduled work, bounded by an absolute deadline.
//
// Every db() call in here is confined to whichever tenant the caller opened a
// context for, so each drain sees only that tenant's rows and behaves exactly
// as it did when there was one business.
// Drips and LeadSquared, in their own lane BESIDE the rest of the pass.
//
// They used to sit in the middle and near the end of one long chain against a
// single deadline, so any slow step before them took the minute: on 8 Dec 2026
// 336 LeadSquared updates, 194 chat summaries and 207 drip steps waited all
// afternoon untried. Started first and awaited last (runPass), they now get the
// whole budget whatever the other steps do. Same deadline, same plan gates, same
// order among themselves (inactivity enrols before the drip drain, so a 0-delay
// first step still fires on the same tick).
async function runCriticalLane(deadlineAt: number, can: (f: Feature) => boolean) {
  // Drips and LeadSquared also run side by side WITHIN the lane: on the first
  // live run 200+ drip steps were due and, one after the other, the LeadSquared
  // step never got a turn.
  const [drips, crm, sessions] = await Promise.all([
    (async () => {
      const clock = stepClock();
      // Inactivity re-engagement → enroll conversations that have gone quiet into
      // the "inactivity" nudge sequence (before draining, so a 0-delay first step
      // can fire on this same tick).
      let inactiveNudges = 0;
      if (Date.now() < deadlineAt) {
      if (can("drips")) try { inactiveNudges = await drainInactiveLeads(100); } catch (e) { console.error("[cron] inactivity", e); }
      }
      clock.lap("inactiveNudges");

      // Drip sequences — advance due enrollments one step (follow-ups, cart recovery).
      let sequences = 0;
      if (Date.now() < deadlineAt) {
      if (can("drips")) try { sequences = await drainSequences(100, deadlineAt); } catch (e) { console.error("[cron] sequences", e); }
      }
      clock.lap("sequences");
      return { inactiveNudges, sequences, stepMs: clock.steps };
    })(),
    (async () => {
      const clock = stepClock();
      // CRM sync queue — replay LeadSquared pushes that failed retriably (outage,
      // rate limit, expired key) and pace campaign-blast timeline records.
      let crmSync = { replayed: 0, deferred: 0, dead: 0, pending: 0, deadTotal: 0 };
      if (Date.now() < deadlineAt && can("integrations")) {
      try {
        const r = await drainCrmSync(100, deadlineAt);
        const stats = await crmSyncStats();   // backlog visibility — dead rows must not be invisible
        crmSync = { ...r, pending: stats.pending, deadTotal: stats.dead };
      } catch (e) { console.error("[cron] crmsync", e); }
      }
      clock.lap("crmSync");
      return { crmSync, stepMs: clock.steps };
    })(),
    (async () => {
      // Its own track: a long LeadSquared update queue used the whole budget
      // and this flush, behind it, got 0 ms run after run (8 Dec 2026).
      const clock = stepClock();
      // CRM session batching — combine each lead's buffered WhatsApp/chat messages
      // into ONE LeadSquared activity once the conversation has gone quiet, instead
      // of one timeline entry per message.
      let crmSessions = { flushed: 0, deferred: 0 };
      if (Date.now() < deadlineAt) {
      if (can("integrations")) try { crmSessions = await flushCrmSessions(100, deadlineAt); } catch (e) { console.error("[cron] crmsessions", e); }
      }
      clock.lap("crmSessions");
      return { crmSessions, stepMs: clock.steps };
    })(),
  ]);
  return {
    inactiveNudges: drips.inactiveNudges, sequences: drips.sequences,
    crmSync: crm.crmSync, crmSessions: sessions.crmSessions,
    stepMs: { ...drips.stepMs, ...crm.stepMs, ...sessions.stepMs },
  };
}

// `slow`: this tick is one of the slow lane's (cronclock.ts SLOW_STEPS) — the
// self-limiting hourly/daily steps are only asked then.
async function runPass(deadlineAt: number, tenantId: string | null = null, slow = true): Promise<Record<string, unknown>> {
    // Plan features (entitlements.ts): jobs for a feature this business's plan
    // does not include are skipped, so drips, follow-ups, rules and the rest
    // stop after a downgrade. Broadcasts, flows and replies are on every plan.
    // Kept fallback: a null tenant is the single unscoped pass that runs when
    // enforcement is off (cronpasses.ts) — the company's deployment-wide pass,
    // so the company's plan applies. Per-business plan gating needs per-tenant
    // passes, i.e. enforcement on.
    const ent = await entitlementsFor(tenantId ?? COMPANY_TENANT_ID);
    const can = (f: Feature) => ent.features.has(f);
    const clock = stepClock();
    // Started first, awaited last — see runCriticalLane.
    const criticalLane = runCriticalLane(deadlineAt, can).catch(e => { console.error("[cron] critical lane", e); return null; });
    let scheduledFired = 0;
    for (const c of await getDueScheduledCampaigns(25)) {
    if (Date.now() > deadlineAt) break;
    try { await fireScheduledCampaign(c); scheduledFired++; } catch (e) { console.error("[cron] fire", c.id, e); }
    }

    clock.lap("scheduledFired");
    let sent = 0, queuesDrained = 0;
    for (const id of await campaignsWithPending()) {
    if (Date.now() > deadlineAt) break;
    try { const r = await drainQueue(id); sent += r.sentNow; queuesDrained++; } catch (e) { console.error("[cron] drain", id, e); }
    }

    clock.lap("broadcasts");
    let autoSends = { sent: 0, failed: 0 };
    if (Date.now() < deadlineAt) {
    try { autoSends = await drainAutoSends(); } catch (e) { console.error("[cron] autosends", e); }
    }

    clock.lap("autoSends");
    // API broadcasting rules — due rule-sends (delay/window elapsed).
    let ruleSends = { sent: 0, failed: 0, skipped: 0 };
    if (Date.now() < deadlineAt) {
    if (can("rules")) try { ruleSends = await drainRuleSends(); } catch (e) { console.error("[cron] rulesends", e); }
    }

    clock.lap("ruleSends");
    // Flow no-reply reminders (waiting blocks with a reminder configured).
    let flowReminders = 0;
    if (Date.now() < deadlineAt) {
    try { flowReminders = await drainFlowReminders(50, deadlineAt); } catch (e) { console.error("[cron] flowreminders", e); }
    }

    clock.lap("flowReminders");
    // Automated ad rules — budget/lead guardians against live insights.
    let adRules = { checked: 0, triggered: 0 };
    if (Date.now() < deadlineAt) {
    if (can("ads")) try { adRules = await drainAdRules(); } catch (e) { console.error("[cron] adrules", e); }
    }

    clock.lap("adRules");
    // Abandoned carts → enroll into the cart-recovery sequence (before draining).
    let cartRecoveries = 0;
    if (Date.now() < deadlineAt) {
    if (can("catalog")) try { cartRecoveries = await drainAbandonedCarts(60); } catch (e) { console.error("[cron] cartrecovery", e); }
    }

    clock.lap("cartRecoveries");
    // Rows added to a connected Google Sheet → that business's Messages.
    let sheetRows = { tabs: 0, rows: 0, failed: 0 };
    if (Date.now() < deadlineAt) {
    try { sheetRows = await drainSheetRows(deadlineAt); } catch (e) { console.error("[cron] sheetrows", e instanceof Error ? e.message : e); }
    }

    clock.lap("sheetRows");
    // AI follow-ups — re-engage chats that have gone quiet (the bot spoke last and
    // the customer never replied) with ONE short, context-aware AI nudge, INSIDE the
    // 24h window only. All channels; stops on reply / human takeover / opt-out.
    let aiFollowups = 0;
    if (Date.now() < deadlineAt) {
    if (can("ai_followups")) try { aiFollowups = await drainAiFollowups(50); } catch (e) { console.error("[cron] aifollowups", e); }
    }

    clock.lap("aiFollowups");
    // Fallback: AI replies whose fire-and-forget job was dropped OR died mid-flight
    // (e.g. a slow voice transcription + reply that timed out the webhook function,
    // leaving needs_reply cleared by the claim but no reply ever sent). The
    // awaiting-reply sweep catches both; reflag each so respondToConversation can
    // re-claim it (the live claim already cleared needs_reply on the stuck ones).
    let aiReplies = 0;
    if (process.env.LLM_BOT_ENABLED !== "false") {
    for (const c of await conversationsAwaitingReply(20, 120_000, { platforms: ["whatsapp"] })) {
      if (Date.now() > deadlineAt) break;
      try {
        await reflagReply(c.id);
        const r = await respondToConversation(c.id);
        if (r.outcome === "sent" || r.outcome === "escalated") aiReplies++;
      } catch (e) { console.error("[cron] aiReply", c.id, e); }
    }
    // The same safety net for Instagram, Messenger and the website chat, which
    // answer inline and had none: a failed inline reply left the lead in
    // silence. Only once the inline attempt is certainly over (SETTLE_MS), one
    // attempt per unanswered message (src/lib/replybackstop.ts).
    for (const c of await conversationsAwaitingReply(20, SETTLE_MS, { platforms: ["instagram", "messenger", "webchat"], newestFirst: true, excludeComments: true })) {
      if (Date.now() > deadlineAt) break;
      try {
        const r = await answerUnanswered(c.id);
        if (r.outcome === "sent" || r.outcome === "escalated") aiReplies++;
        if (r.outcome === "failed") console.error("[cron] backstop", c.platform, c.id, r.detail);
      } catch (e) { console.error("[cron] backstop", c.id, e); }
    }
    }

    clock.lap("aiReplies");
    // Knowledge-base auto-sync: re-crawl a few URL docs that are due (re-embeds
    // only when the page changed) so the KB tracks the org's source pages.
    let kbSync = { checked: 0, updated: 0, unchanged: 0, failed: 0 };
    if (Date.now() < deadlineAt && slow) {
    try { kbSync = await refreshDueUrlDocuments({ olderThanHours: 6, max: 3 }); } catch (e) { console.error("[cron] kbsync", e); }
    }

    clock.lap("kbSync");
    // Instagram token upkeep. A long-lived IG token lasts 60 days and dies
    // invisibly — the channel still reads active while inbound stops — so this
    // extends each one. Self-gated to once a day per channel; the per-minute
    // schedule is not what paces it.
    let igTokens = { checked: 0, refreshed: 0, failed: 0 };
    if (Date.now() < deadlineAt && slow) {
    try { igTokens = await drainIgTokenRefresh(); } catch (e) { console.error("[cron] igtokens", e); }
    }

    clock.lap("igTokens");
    // LeadSquared ownership sweep — mirror who owns each lead in the CRM onto
    // the number that carries it here, so a sales → ops hand-off in LSQ lands in
    // the portal even when nobody configured the LSQ automation webhook. Reads
    // only; writes nothing unless an owner actually changed. Self-throttled to
    // every 10 minutes on a rolling cursor, and OFF until switched on in
    // Settings — it moves conversations between teams' inboxes.
    let crmOwners = { ran: false, checked: 0, moved: 0 } as Awaited<ReturnType<typeof drainCrmOwnerSync>>;
    if (Date.now() < deadlineAt) {
    if (can("integrations")) try { crmOwners = await drainCrmOwnerSync(15); } catch (e) { console.error("[cron] crmowners", e); }
    }

    clock.lap("crmOwners");
    // LeadSquared stage poll — ask the CRM which leads reached the hand-off
    // stage, because LeadSquared has no API for creating the Automation that
    // would otherwise tell us. Runs the same applyLsqLead the webhook runs, so
    // both paths behave identically and running both is harmless. Reads only,
    // seeds on first pass so switching it on enrols nobody, and OFF until
    // configured with a stage.
    let stagePoll = { ran: false } as Awaited<ReturnType<typeof runStagePoll>>;
    if (Date.now() < deadlineAt) {
    if (can("integrations")) try { stagePoll = await runStagePoll(); } catch (e) { console.error("[cron] stagepoll", e); }
    }

    clock.lap("stagePoll");
    // CRM stage results — count people who MOVE to a stage a broadcast counts
    // as a result (crmstageresults.ts). Learns who is already on each stage
    // first and counts nobody while it does. Reads only; sends nothing. Every
    // 5th tick: arrivals are timed by the CRM's own change time, not the pass.
    let crmStageResults = { ran: false } as Awaited<ReturnType<typeof runCrmStageResults>>;
    if (Date.now() < deadlineAt && slow) {
    if (can("integrations")) try { crmStageResults = await runCrmStageResults(); } catch (e) { console.error("[cron] crmstageresults", e); }
    }

    clock.lap("crmStageResults");
    // Ad archive — copy Meta's daily ad insights into our own table, so the
    // history survives Meta's 37-month cliff, auto-archiving, and a campaign
    // deleted in Ads Manager. Self-throttled to every 6 hours over a trailing
    // 28-day window (Meta restates attribution for weeks), and OFF until
    // switched on in the Ads tab.
    let adsArchive = { ran: false, stored: 0 } as Awaited<ReturnType<typeof drainAdsSnapshot>>;
    if (Date.now() < deadlineAt && slow) {
    if (can("ads")) try { adsArchive = await drainAdsSnapshot(); } catch (e) { console.error("[cron] adsarchive", e); }
    }

    clock.lap("adsArchive");
    // Hourly health sweep — Meta token/webhook-subscription checks + CRM backlog;
    // WhatsApps NEW failures to the configured alert phone (state transitions only).
    let health = { checked: false, alerts: 0, failing: 0 };
    if (Date.now() < deadlineAt && slow) {
    try { health = await drainHealthAlerts(); } catch (e) { console.error("[cron] health", e); }
    }

    clock.lap("health");
    // Monthly inbox hygiene — chats left escalated for 30+ days go back to
    // active with the bot re-enabled, so the Escalated queue reflects what
    // actually needs a human. Self-throttled to ~once every 30 days.
    let escalationSweep: { ran: boolean; reset: number; reason?: string } = { ran: false, reset: 0 };
    if (Date.now() < deadlineAt && slow) {
    try { escalationSweep = await drainEscalationSweep(); } catch (e) { console.error("[cron] escalationsweep", e); }
    }

    clock.lap("escalationSweep");
    // Bot back on in chats the team has gone quiet in (Settings → Automatic
    // messages; on by default, 12 hours). Answers only; starts nothing.
    let botResume: { resumed: number; reason?: string } = { resumed: 0 };
    if (Date.now() < deadlineAt && slow) {
    try { botResume = await drainBotResume(); } catch (e) { console.error("[cron] botresume", e); }
    }

    clock.lap("botResume");
    // Daily digest to this workspace's admins. Off until switched on; sends once
    // per business day after its hour (digest.ts).
    let dailyDigest: { sent: number; reason?: string } = { sent: 0 };
    if (Date.now() < deadlineAt && slow) {
    if (can("ai_assist")) try { dailyDigest = await drainDailyDigest(); } catch (e) { console.error("[cron] dailydigest", e); }
    }
    clock.lap("dailyDigest");
    const lane = await criticalLane;
  return {
    scheduledFired, queuesDrained, sent, autoSends, ruleSends, flowReminders, adRules, cartRecoveries, sheetRows,
    inactiveNudges: lane?.inactiveNudges ?? 0, sequences: lane?.sequences ?? 0, aiFollowups, aiReplies, kbSync, igTokens,
    crmSync: lane?.crmSync ?? { replayed: 0, deferred: 0, dead: 0, pending: 0, deadTotal: 0 },
    crmSessions: lane?.crmSessions ?? { flushed: 0, deferred: 0 },
    crmOwners, stagePoll, crmStageResults, adsArchive, health, escalationSweep, botResume, dailyDigest,
    stepMs: { main: clock.steps, lane: lane?.stepMs ?? {} },
  };
}

export async function POST(req: Request) {
  if (!cronOk(req)) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const startedAt = Date.now();

  // Liveness heartbeat — the health card flags "cron stalled" when this goes
  // stale. Written OUTSIDE any tenant context and pinned to the company,
  // because it describes the cron process rather than a business: written
  // inside a pass it would become one row per tenant and the card would be
  // reporting whichever tenant happened to be served last.
  void setPlatformSetting("cron_last_tick", new Date().toISOString()).catch(() => undefined);

  // ?wait=1 runs the tick before answering and returns what it did — for a
  // person debugging a run, or a caller that can wait the full minute.
  if (new URL(req.url).searchParams.get("wait") === "1") {
    try { return NextResponse.json(await runTick(startedAt)); }
    catch (err) { return NextResponse.json({ error: String(err) }, { status: 500 }); }
  }

  // Everyone else gets an answer at once and the work runs after it. cron-job.org
  // waits at most 30 seconds and a tick runs up to ~55, so every run used to read
  // "Failed (timeout)" while still working. after() keeps the function alive for
  // the work (bounded by maxDuration), and the deadline is unchanged, so runs do
  // not overlap any more than before. What each run did: cron_last_run.
  after(async () => {
    try { await runTick(startedAt); } catch (e) { console.error("[cron] tick", e); }
  });
  return NextResponse.json({ accepted: true, startedAt: new Date(startedAt).toISOString() });
}

async function runTick(startedAt: number): Promise<Record<string, unknown>> {
  const DEADLINE = 45_000;
  const slow = slowTick(startedAt);
  try {
    const tenants = await sendingTenants();
    const passes: Record<string, unknown>[] = [];
    const perTenant: Record<string, unknown>[] = [];

    for (let i = 0; i < tenants.length; i++) {
      // Recomputed every iteration rather than divided up front, so a tenant
      // with an empty queue donates the rest of its slice instead of wasting
      // it. With one tenant this is the whole 45s — exactly today's budget.
      const left = tenants.length - i;
      const slice = Math.max(0, startedAt + DEADLINE - Date.now()) / left;
      const deadlineAt = Date.now() + slice;

      const id = tenants[i];
      const r = id
        ? await withTenantIfEnabled(id, () => runPass(deadlineAt, id, slow))
        : await runPass(deadlineAt, null, slow);
      passes.push(r);
      if (id) perTenant.push({ tenantId: id, ...r });
    }

    // Housekeeping runs ONCE and unscoped: wa_webhook_dedup and the login
    // throttle are platform tables with no tenant column, so pruning them
    // inside a pass would either repeat the same work N times or, under a
    // confined client with no policy for them, silently prune nothing.
    if (slow) {
    try { await pruneEphemeral(); } catch (e) { console.error("[cron] prune", e); }

    // Storage and database housekeeping, once a day and unscoped for the same
    // reason: files past each business's retention, voice notes, send records
    // rolled into daily totals, stale AI cache, OTP records, idle flow
    // sessions, unfinished browser uploads (retention.ts). Bounded by time.
    try { await runStorageHousekeeping({ deadlineAt: startedAt + 55_000 }); } catch (e) { console.error("[cron] housekeeping", e); }
    }

    // Billing lifecycle, also once and unscoped: it reads the tenant REGISTER,
    // which is platform-level, and its whole job is to act on tenants the
    // per-tenant passes above have already skipped. Running it inside a pass
    // would scope it to a tenant that, by definition, is still allowed to send.
    //
    // Until this existed, `trial_ends_at` and `grace_until` were written by the
    // owner and then only ever displayed: a trial set to expire on the 14th
    // stayed `trialing` after the 14th, tenantMaySend() kept returning true,
    // and the tenant broadcast for free indefinitely.
    // Trials and grace periods end by the day, so the slow lane is soon enough.
    let billing = { suspended: 0, overdue: 0 };
    if (slow) try {
      const r = await advanceBilling();
      billing = { suspended: r.applied.length, overdue: r.overdue.length };
      for (const f of r.failed) console.error("[cron] billing sweep could not update", f.tenantId, f.error);
    } catch (e) { console.error("[cron] billing", e); }

    const total = passes.reduce(mergePasses, {});
    const result = { ...(perTenant.length > 1 ? { ...total, tenants: perTenant } : total), billing };

    // The last run, readable without the host's logs: how long each step took
    // and what the drips / LeadSquared lane did. Counts and timings only.
    const stepMs = (total.stepMs ?? {}) as { main?: Record<string, number>; lane?: Record<string, number> };
    console.log(JSON.stringify({ tag: "cron_tick", ms: Date.now() - startedAt, slowest: slowestSteps(stepMs.main ?? {}, 3), lane: stepMs.lane }));
    await setPlatformSetting("cron_last_run", {
      at: new Date(startedAt).toISOString(), ms: Date.now() - startedAt,
      slowest: slowestSteps(stepMs.main ?? {}, 5), stepMs,
      sent: total.sent ?? 0, sequences: total.sequences ?? 0, inactiveNudges: total.inactiveNudges ?? 0,
      crmSync: total.crmSync ?? null, crmSessions: total.crmSessions ?? null,
    }).catch(() => undefined);
    return result;
  } catch (err) {
    console.error("[cron] tick failed", err);
    throw err;
  }
}

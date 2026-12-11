import {
  getCampaign, updateCampaign, enqueue, claimPending, queueVariables, markQueue, releaseQueue, countPending, countQueueTotal,
  logCounts, dailySentCount, recipientsForAudience, getDueScheduledSends, claimScheduledSends, releaseScheduled, markScheduled, armFlow,
  phonesAlreadySent,
  type Campaign,
} from "./store";
import { audienceBatchIds } from "./batchids";
import { sendCampaign, getCreds } from "./whatsapp";
import { fillRecipients } from "./contactdetails";
import { credsFor, explicitDefaultChannel } from "./channels";
import { getDailyCap } from "./quota";
import { automationReserve } from "./automationreserve";
import { pacingOf, pacingRoom, campaignSentToday, skipWhenOf, phonesMatching } from "./broadcastpacing";

const CHUNK = Math.max(1, parseInt(process.env.WA_SEND_CHUNK ?? "80", 10));

export interface DrainResult {
  sentNow: number; queuedRemaining: number; status: Campaign["status"];
  failedNow: number; skippedNow: number;
  // The single most useful sentence about why this drain did not send more.
  // Callers used to get only sentNow, so "nothing went out" and "everything
  // went out" were indistinguishable from the outside.
  reason: string | null;
}

// Sends one chunk of a campaign's pending queue, respecting the daily cap, then
// recomputes counters from the log.
export async function drainQueue(campaignId: string, maxToSend = CHUNK): Promise<DrainResult> {
  const campaign = await getCampaign(campaignId);
  if (!campaign) return { sentNow: 0, queuedRemaining: 0, status: "failed", failedNow: 0, skippedNow: 0, reason: "Campaign not found." };

  const cap = await getDailyCap();
  // Room left for automatic messages (reminders, confirmations) is not ours to
  // spend: a broadcast that took it made the evening's reminders miss their
  // time and get dropped (automationreserve.ts).
  const reserve = await automationReserve(cap);
  // Unreadable count → no headroom this tick, never a full day's (WABA-006).
  const sentToday = await dailySentCount().catch(() => cap);
  const headroom = Math.max(0, cap - sentToday - reserve);
  let claim = Math.min(maxToSend, headroom);
  let sentNow = 0, failedNow = 0, skippedNow = 0;
  const errs: string[] = [];
  const skipNotes: string[] = [];
  let stopNote: string | null = null;
  // A paced broadcast: so many a day, within set hours (broadcastpacing.ts).
  const pacing = pacingOf(campaign.audience);
  let paceNote: string | null = null;
  if (pacing && claim > 0) {
    const room = pacingRoom(pacing, await campaignSentToday(campaignId), new Date());
    claim = Math.min(claim, room.room);
    paceNote = room.reason;
  }

  if (claim > 0) {
    const claimed = await claimPending(campaignId, claim);
    // Second line of defence behind the claim: never send to a phone this
    // campaign has already logged a send for. Costs one indexed lookup per
    // chunk and makes a duplicate structurally impossible rather than merely
    // unlikely. Already-sent rows are retired from the queue so they are not
    // re-claimed every tick.
    const already = claimed.length ? await phonesAlreadySent(campaignId, claimed.map(c => c.phone)) : new Set<string>();
    let chunk = claimed.filter(c => !already.has(c.phone));
    const dupes = claimed.filter(c => already.has(c.phone));
    // Someone who has done what the broadcast asks since it was queued
    // (registered for the session) is skipped, not told again.
    const skipWhen = skipWhenOf(campaign.audience);
    if (skipWhen && chunk.length) {
      const done = await phonesMatching(chunk.map(c => c.phone), skipWhen);
      const held = chunk.filter(c => done.has(c.phone.replace(/\D/g, "").slice(-10)));
      if (held.length) {
        await markQueue(held.map(c => c.id), "skipped");
        chunk = chunk.filter(c => !held.includes(c));
        skippedNow += held.length;
        skipNotes.push(`${held.length} ${skipWhen.label}`);
      }
    }
    if (dupes.length) {
      console.warn(`[drain] ${campaignId}: skipped ${dupes.length} already-sent recipient(s)`);
      await markQueue(dupes.map(c => c.id), "sent");
    }
    if (chunk.length > 0) {
      // Recipients with their own values (fee reminders) carry them; the rest
      // get the campaign's inside sendCampaign.
      const own = await queueVariables(chunk.map(c => c.id));
      const r = await sendCampaign({
        campaignId,
        templateName: campaign.templateName,
        languageCode: campaign.languageCode,
        variables: campaign.variables,
        recipients: chunk.map(c => ({ phone: c.phone, fullName: c.fullName, variables: own.get(c.id) })),
        headerImageUrl: campaign.headerImageUrl,
        channel: (await credsFor(campaign.channelId)) ?? (await explicitDefaultChannel()),
      });
      // Only the people the send actually reached are done. A send that
      // stopped early (dead token, rate limit, five failures in a row) leaves
      // the rest untried: they go back to the queue for the next tick, instead
      // of being marked "sent" and lost (audit WABA-003).
      const done = chunk.slice(0, Math.min(chunk.length, r.attempted ?? chunk.length));
      const untried = chunk.slice(done.length);
      await markQueue(done.map(c => c.id), "sent");
      if (untried.length) await releaseQueue(untried.map(c => c.id));
      if (r.stopped) stopNote = r.stopped;
      // Bot on broadcast: arm each delivered recipient so their reply starts the flow.
      if (campaign.replyFlowId && done.length) await armFlow(done.map(c => c.phone), campaign.replyFlowId, campaign.id).catch(() => undefined);
      sentNow = r.sentCount;
      failedNow = r.failedCount;
      skippedNow += r.skippedCount;
      if (r.errors.length) errs.push(...r.errors);
      if (r.skipReasons.length) skipNotes.push(...r.skipReasons);
    }
  }

  // Unreadable: keep the last numbers rather than write a short count onto the campaign.
  const counts = await logCounts(campaignId).catch(() => null);
  const known = counts ?? { sent: campaign.sentCount ?? 0, failed: campaign.failedCount ?? 0 };
  const queuedRemaining = await countPending(campaignId);
  const queueTotal = await countQueueTotal(campaignId);
  const status: Campaign["status"] =
    queuedRemaining > 0 ? "sending" :
    known.sent > 0 ? (known.failed === 0 ? "sent" : "partial") :
    known.failed > 0 ? "failed" : "sent";

  // Held back but nothing technically wrong — still the answer to "why did it
  // send to nobody?", so it must reach the caller rather than only the log.
  const skipNote = skipNotes.length ? `Skipped ${skipNotes.join(", ")}.` : null;
  const failNote = known.failed > 0 ? (errs.slice(0, 3).join(" | ") || `${known.failed} failed`) : null;
  const errorSummary = queuedRemaining > 0
    ? (stopNote ? `${queuedRemaining} queued. ${stopNote}`
      : headroom <= 0 ? `Daily limit (${cap}, ${reserve} kept for automatic messages) reached — ${queuedRemaining} queued, resumes after reset.`
      : paceNote ? `${queuedRemaining} queued. ${paceNote}` : `${queuedRemaining} queued — sending in the background.`)
    : (failNote ?? skipNote);

  // What the caller shows a human. Prefer the hard failure, then the skips, and
  // only then the cap — a Meta rejection is more actionable than a queue note.
  const reason = failNote
    ?? (sentNow === 0 && stopNote ? stopNote : null)
    ?? (sentNow === 0 && skipNote ? skipNote : null)
    ?? (claim <= 0 && headroom <= 0 ? `Daily send limit (${cap}, ${reserve} kept for automatic messages) already reached — nothing sent.` : null)
    ?? (claim <= 0 && paceNote ? paceNote : null);

  await updateCampaign(campaignId, {
    status,
    ...(counts ? { sentCount: counts.sent, failedCount: counts.failed } : {}),
    ...(queueTotal > 0 ? { totalRecipients: Math.max(queueTotal, known.sent + known.failed) } : {}),
    sentAt: campaign.sentAt ?? new Date().toISOString(), errorSummary,
  });

  return { sentNow, queuedRemaining, status, failedNow, skippedNow, reason };
}

export interface StartResult {
  enqueued: number; sentNow: number; queuedRemaining: number; status: Campaign["status"];
  message: string;
  failed: number; skipped: number; reason: string | null;
}

export async function startSend(campaign: Campaign, recipients: { phone: string; fullName: string; variables?: string[] }[]): Promise<StartResult> {
  const { token, phoneId } = getCreds((await credsFor(campaign.channelId)) ?? (await explicitDefaultChannel()));
  if (!token || !phoneId) {
    const why = "WhatsApp credentials not configured for this number.";
    return { enqueued: 0, sentNow: 0, queuedRemaining: 0, status: campaign.status, message: why, failed: 0, skipped: 0, reason: why };
  }

  // Blanks from each person's details (contactdetails.ts) are filled now, so the
  // queue keeps what each person is sent: the chat thread reads it back, and a
  // send paced over days doesn't change values halfway. Unreadable → queued
  // unfilled; the send looks again and holds back anyone it still can't fill.
  const people = await fillRecipients(campaign.variables, recipients).catch(() => recipients);
  const enqueued = await enqueue(campaign.id, people);
  if (enqueued === 0) {
    const why = "No valid recipients — every number was blank, malformed, or a duplicate.";
    return { enqueued: 0, sentNow: 0, queuedRemaining: await countPending(campaign.id), status: campaign.status, message: why, failed: 0, skipped: 0, reason: why };
  }

  await updateCampaign(campaign.id, { status: "sending", totalRecipients: recipients.length });
  const drain = await drainQueue(campaign.id);
  return {
    enqueued, sentNow: drain.sentNow, queuedRemaining: drain.queuedRemaining, status: drain.status,
    failed: drain.failedNow, skipped: drain.skippedNow, reason: drain.reason,
    message: drain.queuedRemaining > 0
      ? `Queued ${enqueued} — ${drain.sentNow} sent now, ${drain.queuedRemaining} finishing in the background.`
      // "Sent to 0 recipients." on its own told nobody anything. If nothing went
      // out, the message IS the reason.
      : drain.sentNow === 0 && drain.reason
        ? `Sent to nobody — ${drain.reason}`
        : `Sent to ${drain.sentNow} recipient${drain.sentNow !== 1 ? "s" : ""}.`,
  };
}

// Fires a scheduled campaign by recomputing its audience (all/tag).
export async function fireScheduledCampaign(campaign: Campaign): Promise<void> {
  await updateCampaign(campaign.id, { scheduledFor: null });
  const aud = campaign.audience;
  if (!aud || aud.mode === "recipients") {
    await updateCampaign(campaign.id, { status: "failed", errorSummary: "Scheduled campaign has no audience filter." });
    return;
  }
  // The whole audience, batches included. This used to pass only tag/key/value,
  // so a broadcast SCHEDULED to a batch reached here without its batch, threw
  // "Batch audience is missing a batch" into the cron log, and never went out.
  const recipients = await recipientsForAudience({ mode: aud.mode, tag: aud.tag, key: aud.key, value: aud.value, batchIds: audienceBatchIds(aud) });
  if (recipients.length === 0) {
    await updateCampaign(campaign.id, { status: "sent", totalRecipients: 0, sentAt: new Date().toISOString(), errorSummary: "No recipients at fire time." });
    return;
  }
  await startSend(campaign, recipients);
}

// Processes due event-triggered auto-sends (grouped by their config campaign).
export async function drainAutoSends(maxItems = 150): Promise<{ sent: number; failed: number }> {
  let sent = 0, failed = 0;
  const candidates = await getDueScheduledSends(maxItems);
  if (candidates.length === 0) return { sent, failed };
  // Only what this run wins is sent (audit WABA-004).
  const due = await claimScheduledSends(candidates.map(d => d.id));
  if (due.length === 0) return { sent, failed };

  const byCampaign = new Map<string, typeof due>();
  for (const d of due) { const g = byCampaign.get(d.campaignId) ?? []; g.push(d); byCampaign.set(d.campaignId, g); }

  for (const [cid, group] of byCampaign) {
    const campaign = await getCampaign(cid);
    if (!campaign) { for (const d of group) { await markScheduled(d.id, "failed", "config not found"); failed++; } continue; }
    try {
      const r = await sendCampaign({
        campaignId: campaign.id,
        templateName: campaign.templateName,
        languageCode: campaign.languageCode,
        variables: campaign.variables,
        recipients: group.map(d => ({ phone: d.phone, fullName: d.recipientName })),
        headerImageUrl: campaign.headerImageUrl,
        channel: (await credsFor(campaign.channelId)) ?? (await explicitDefaultChannel()),
      });
      // A send that stopped early never tried the rest: they go back for the
      // next run rather than being marked "sent" (audit WABA-003).
      const done = group.slice(0, Math.min(group.length, r.attempted ?? group.length));
      const untried = group.slice(done.length);
      if (untried.length) await releaseScheduled(untried.map(d => d.id));
      if (campaign.replyFlowId && done.length) await armFlow(done.map(d => d.phone), campaign.replyFlowId, campaign.id).catch(() => undefined);
      // Don't blanket-mark "sent": a whole-batch rejection (e.g. the template
      // isn't on this number's WABA) comes back with sentCount 0 and errors —
      // record those as failed with the Meta reason instead of a false success.
      if (r.sentCount === 0 && r.failedCount > 0) {
        const reason = r.errors[0] || "send failed (all recipients)";
        for (const d of done) { await markScheduled(d.id, "failed", reason); failed++; }
      } else {
        for (const d of done) { await markScheduled(d.id, "sent"); sent++; }
      }
    } catch (err) {
      for (const d of group) { await markScheduled(d.id, "failed", String(err)); failed++; }
    }
  }
  return { sent, failed };
}

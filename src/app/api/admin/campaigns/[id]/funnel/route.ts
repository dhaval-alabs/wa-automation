import { featureGate } from "@/lib/featuregate";
import { NextResponse } from "next/server";
import { campaignFunnel, campaignFailureReasons, optoutSet, retargetRecipients, type RetargetSegment } from "@/lib/store";
import { scopeFor } from "@/lib/campaignscope";
import { collapseRecipients, failureReasonsOf, loadLogRows, segmentRecipients, timingOf } from "@/lib/campaignrecipients";
import { explainSendFailure } from "@/lib/sendfailure";
import { campaignClickStats, campaignRepliedCount, campaignPerDay } from "@/lib/links";
import { loadCampaignResults, resultChoiceFor } from "@/lib/contactevents";
import { scoped } from "@/lib/routescope";
import { lastInboundByPhone } from "@/lib/campaignfilter";
import { errorBody } from "@/lib/plainerror";
import { sendProgress } from "@/lib/sendprogress";
import { shownTarget } from "@/lib/personalchat";

export const dynamic = "force-dynamic";

// not_delivered: everyone it hasn't reached (campaignrecipients.ts), worked out per person.
const SEGMENTS: (RetargetSegment | "not_delivered")[] = ["sent_not_delivered", "delivered_not_read", "read", "failed", "not_delivered"];

// GET — full stats for one campaign, or one series: delivery funnel +
// clicked/replied counts + per-day series + campaign info (AiSensy-style detail
// page). Passing ?segment= additionally returns retargetable recipients for
// that segment.
export const GET = scoped(async (req: Request, { params }: { params: Promise<{ id: string }> }) => {
  // Read, click and reply rates and the re-queue list are a Growth feature
  // (entitlements.ts). Delivery counts stay on every plan, on the campaign itself.
  { const gate = await featureGate("broadcast_insights"); if (gate) return gate; }
  const { id } = await params;
  const segment = new URL(req.url).searchParams.get("segment") as RetargetSegment | "not_delivered" | null;
  try {
    const scope = await scopeFor(decodeURIComponent(id));
    if (!scope) return NextResponse.json({ error: "Campaign not found" }, { status: 404 });
    const { ids } = scope;
    // One campaign, or one with its retries: every number on the page counts a
    // person once, by their best result (Recipients does). A recurring sender's
    // runs are different messages, so they still count once per run.
    const perPerson = !scope.info.series || scope.retryGroup;

    if (segment && SEGMENTS.includes(segment)) {
      // People whose BEST result is the segment: someone a retry reached is not "failed".
      const [funnel, recipients] = await Promise.all([
        campaignFunnel(ids, { acrossRuns: perPerson }),
        perPerson || segment === "not_delivered" ? (async () => segmentRecipients(collapseRecipients(await loadLogRows(ids)), segment, await optoutSet(), segment === "read" ? await lastInboundByPhone() : undefined))() : retargetRecipients(ids, segment as RetargetSegment),
      ]);
      return NextResponse.json({ funnel, segment, recipients });
    }

    const [funnel, clicks, replied, logRows, runReasons] = await Promise.all([
      campaignFunnel(ids, { acrossRuns: perPerson }),
      campaignClickStats(ids),
      campaignRepliedCount(ids, scope.repliedSince),
      loadLogRows(ids),
      perPerson ? Promise.resolve(null) : campaignFailureReasons(ids),
    ]);
    const recipients = collapseRecipients(logRows);
    // Failed PEOPLE by Meta's raw text, plus what it means and what to do
    // (sendfailure.ts): the reasons add up to the failed count on the page.
    const failureReasons = (runReasons ?? failureReasonsOf(recipients)).map(r => ({ ...r, ...(({ reason: meaning, fix, retryable }) => ({ meaning, fix, retryable }))(explainSendFailure(r.reason)) }));
    const timing = timingOf(recipients);
    const retryable = recipients.filter(r => r.status === "failed" && r.retryable).length;
    const [perDay, results] = await Promise.all([
      campaignPerDay(ids, clicks.perDayClicks),
      // What the people it reached did next, as its template (or it) counts them (contactevents.ts).
      loadCampaignResults(logRows, await resultChoiceFor(scope.key, scope.info.templateName)),
    ]);
    return NextResponse.json({
      funnel,
      clicked: clicks.clicked,
      replied,
      perDay,
      // Grouped "why did these fail" — the actionable half of a failure count.
      failureReasons,
      // How long from sending to delivered and to read, over the people with both times.
      timing,
      // Failed people a retry can reach (not "not on WhatsApp" / "stopped marketing").
      retryable,
      results,
      // While messages are still queued: sent / held back / failed / waiting, for the bar.
      // A failed count hides the bar; it never takes the page down.
      progress: await sendProgress(ids).catch(() => null),
      info: {
        ...scope.info,
        ctaUrl: shownTarget(clicks.ctaUrl),
        clickTracking: clicks.trackedRecipients > 0,
      },
    });
  } catch (err) {
    return NextResponse.json(errorBody(err), { status: 500 });
  }
});

import { featureGate } from "@/lib/featuregate";
import { NextResponse } from "next/server";
import { campaignFunnel, retargetRecipients, campaignFailureReasons, type RetargetSegment } from "@/lib/store";
import { scopeFor } from "@/lib/campaignscope";
import { collapseRecipients, loadLogRows, timingOf } from "@/lib/campaignrecipients";
import { explainSendFailure } from "@/lib/sendfailure";
import { campaignClickStats, campaignRepliedCount, campaignPerDay } from "@/lib/links";
import { errorMessage } from "@/lib/errors";
import { scoped } from "@/lib/routescope";

export const dynamic = "force-dynamic";

const SEGMENTS: RetargetSegment[] = ["sent_not_delivered", "delivered_not_read", "read", "failed"];

// GET — full stats for one campaign, or one series: delivery funnel +
// clicked/replied counts + per-day series + campaign info (AiSensy-style detail
// page). Passing ?segment= additionally returns retargetable recipients for
// that segment.
export const GET = scoped(async (req: Request, { params }: { params: Promise<{ id: string }> }) => {
  // Read, click and reply rates and the re-queue list are a Growth feature
  // (entitlements.ts). Delivery counts stay on every plan, on the campaign itself.
  { const gate = await featureGate("broadcast_insights"); if (gate) return gate; }
  const { id } = await params;
  const segment = new URL(req.url).searchParams.get("segment") as RetargetSegment | null;
  try {
    const scope = await scopeFor(decodeURIComponent(id));
    if (!scope) return NextResponse.json({ error: "Campaign not found" }, { status: 404 });
    const { ids } = scope;

    if (segment && SEGMENTS.includes(segment)) {
      const [funnel, recipients] = await Promise.all([campaignFunnel(ids), retargetRecipients(ids, segment)]);
      return NextResponse.json({ funnel, segment, recipients });
    }

    const [funnel, clicks, replied, rawReasons, logRows] = await Promise.all([
      campaignFunnel(ids),
      campaignClickStats(ids),
      campaignRepliedCount(ids, scope.repliedSince),
      campaignFailureReasons(ids),
      loadLogRows(ids),
    ]);
    // Meta's raw text, plus what it means and what to do (sendfailure.ts).
    const failureReasons = rawReasons.map(r => ({ ...r, ...(({ reason: meaning, fix, retryable }) => ({ meaning, fix, retryable }))(explainSendFailure(r.reason)) }));
    const recipients = collapseRecipients(logRows);
    const timing = timingOf(recipients);
    const retryable = recipients.filter(r => r.status === "failed" && r.retryable).length;
    const perDay = await campaignPerDay(ids, clicks.perDayClicks);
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
      info: {
        ...scope.info,
        ctaUrl: clicks.ctaUrl,
        clickTracking: clicks.trackedRecipients > 0,
      },
    });
  } catch (err) {
    return NextResponse.json({ error: errorMessage(err) }, { status: 500 });
  }
});

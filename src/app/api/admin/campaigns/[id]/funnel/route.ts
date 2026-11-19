import { featureGate } from "@/lib/featuregate";
import { NextResponse } from "next/server";
import { campaignFunnel, retargetRecipients, getCampaign, campaignFailureReasons, listSeriesRuns, type RetargetSegment } from "@/lib/store";
import { campaignClickStats, campaignRepliedCount, campaignPerDay } from "@/lib/links";
import { historyRow, isSeriesKey, summariseSeries } from "@/lib/series";
import { errorMessage } from "@/lib/errors";
import { scoped } from "@/lib/routescope";

export const dynamic = "force-dynamic";

const SEGMENTS: RetargetSegment[] = ["sent_not_delivered", "delivered_not_read", "read", "failed"];

type Scope = {
  ids: string[];
  repliedSince: string;
  info: { name: string; templateName: string; sentOn: string; status: string; totalRecipients: number; series: boolean };
};

// What a dashboard covers. "series:<key>" (e.g. series:fee-reminders) is the
// one History entry for a recurring sender: every run, read as one campaign.
async function scopeFor(id: string): Promise<Scope | null> {
  if (id.startsWith("series:")) {
    const key = id.slice("series:".length);
    if (!isSeriesKey(key)) return null;
    const runs = await listSeriesRuns(key);   // newest first
    if (!runs.length) return null;
    const s = summariseSeries(runs.map(r => historyRow(r, undefined)))[0];
    const first = runs[runs.length - 1], latest = runs[0];
    return {
      ids: runs.map(r => r.id),
      repliedSince: first.sentAt ?? first.createdAt,
      info: { name: s.name ?? key, templateName: s.templateName, sentOn: latest.sentAt ?? latest.createdAt, status: s.status, totalRecipients: s.totalRecipients, series: true },
    };
  }
  const campaign = await getCampaign(id);
  if (!campaign) return null;
  const sentOn = campaign.sentAt ?? campaign.createdAt;
  return {
    ids: [campaign.id],
    repliedSince: sentOn,
    info: { name: campaign.name ?? campaign.templateName, templateName: campaign.templateName, sentOn, status: campaign.status, totalRecipients: campaign.totalRecipients, series: false },
  };
}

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

    const [funnel, clicks, replied, failureReasons] = await Promise.all([
      campaignFunnel(ids),
      campaignClickStats(ids),
      campaignRepliedCount(ids, scope.repliedSince),
      campaignFailureReasons(ids),
    ]);
    const perDay = await campaignPerDay(ids, clicks.perDayClicks);
    return NextResponse.json({
      funnel,
      clicked: clicks.clicked,
      replied,
      perDay,
      // Grouped "why did these fail" — the actionable half of a failure count.
      failureReasons,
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

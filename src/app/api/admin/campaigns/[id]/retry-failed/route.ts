import { NextResponse } from "next/server";
import { featureGate, trialRecipientsLeft } from "@/lib/featuregate";
import { scoped } from "@/lib/routescope";
import { currentUser, requireAdmin } from "@/lib/auth";
import { callerTenantId } from "@/lib/tenantstore";
import { db } from "@/lib/supabase";
import { getCampaign, optoutSet } from "@/lib/store";
import { scopeFor } from "@/lib/campaignscope";
import { collapseRecipients, loadLogRows, retryPlanFor, type Recipient } from "@/lib/campaignrecipients";
import { runBroadcast, BroadcastError } from "@/lib/broadcast";
import { isSeriesKey } from "@/lib/series";
import { lastInboundByPhone } from "@/lib/campaignfilter";
import { ruleForCampaigns, requeueRuleSends } from "@/lib/apirules-retry";
import { logActivity } from "@/lib/team";
import { errorMessage } from "@/lib/errors";
import { errorBody } from "@/lib/plainerror";
import { consentMissing } from "@/lib/audience";
import { waitingPhones } from "@/lib/sendprogress";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

// "Retry failed" on a campaign dashboard, and "Retry in this campaign" for one
// group on History's "Send again to the people who…" card (?segment=, 7 Dec
// 2026: failed | sent_not_delivered | delivered_not_read | read; failed when
// none is given; not_delivered = everyone it hasn't reached, 9 Dec 2026).
//
//   GET  → the plan: how many will be sent again, and who is left out and why
//   POST → send it
//
// Who, for failed (retryPlanFor): people whose BEST status is still failed (someone who failed in one run
// and was delivered in another is not sent again), whose failure a retry can
// fix (sendfailure.ts: never "not on WhatsApp" or "stopped marketing"), and who
// have not opted out since. For another group: everyone whose best status is
// that group, minus anyone who opted out since.
//
// How: each retry is a new run of the same template, values, image and number,
// in the SAME History entry. The original joins a series if it was not in one,
// so History shows ONE row and one dashboard over the original and its retries.
// It is a new run on purpose: the send queue holds a phone once per campaign and
// counts a failed send as sent, which is what stops duplicate sends, so a retry
// inside the original campaign would be refused for exactly these people.

async function plan(id: string, req: Request) {
  const segment = new URL(req.url).searchParams.get("segment") || "failed";
  const scope = await scopeFor(decodeURIComponent(id));
  if (!scope) return null;
  const all = collapseRecipients(await loadLogRows(scope.ids));
  // Unreadable opt-out list → stop, never "nobody opted out" (audit WABA-005).
  const optedOut = await optoutSet().catch(() => null);
  if (!optedOut) throw new Error("Couldn't check who has opted out. Nothing was sent. Try again in a minute.");
  // "Didn't get it at all" includes people held back for no opt-in only if one
  // has been recorded since. A failed check leaves them all out (fail closed):
  // sending would only hold them back again.
  const noConsentLast10 = segment === "not_delivered"
    ? await consentMissing(all.filter(r => r.status === "skipped").map(r => r.phone)).catch(() => new Set(all.map(r => r.phone.replace(/\D/g, "").slice(-10))))
    : undefined;
  return { scope, segment, plan: retryPlanFor(all, segment, optedOut, segment === "read" ? await lastInboundByPhone() : undefined, { noConsentLast10, waitingLast10: await waitingPhones(scope.ids) }) };
}

export const GET = scoped(async (req: Request, { params }: { params: Promise<{ id: string }> }) => {
  if (!(await requireAdmin())) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  { const gate = await featureGate("broadcast_insights"); if (gate) return gate; }
  try {
    const p = await plan((await params).id, req);
    if (!p) return NextResponse.json({ error: "Campaign not found" }, { status: 404 });
    return NextResponse.json({ willSend: p.plan.send.length, leftOut: p.plan.leftOut });
  } catch (err) {
    return NextResponse.json(errorBody(err), { status: 500 });
  }
});

export const POST = scoped(async (req: Request, { params }: { params: Promise<{ id: string }> }) => {
  if (!(await requireAdmin())) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  { const gate = await featureGate("broadcast_insights"); if (gate) return gate; }
  const { id } = await params;
  try {
    const p = await plan(id, req);
    if (!p) return NextResponse.json({ error: "Campaign not found" }, { status: 404 });
    if (!p.plan.send.length) return NextResponse.json({ error: p.segment === "failed" ? "Nobody to retry: every failure left is one a retry can't fix." : "Nobody to send to: everyone in this group has opted out since, or moved on.", leftOut: p.plan.leftOut }, { status: 400 });

    // A rule's messages go back through the rule (apirules-retry.ts): each
    // person's own values and image, the rule's number, logged in this entry.
    const rule = await ruleForCampaigns(p.scope.ids);
    if (rule) {
      if (!rule.active) return NextResponse.json({ error: "This automatic message is switched off. Turn it on to retry its failed messages." }, { status: 409 });
      const { queued, missing } = await requeueRuleSends(rule, p.plan.send.map(r => r.phone));
      void logActivity(await currentUser(), "broadcast.retry_failed", `${p.scope.info.name}: ${queued} queued through the rule`);
      return NextResponse.json({
        success: queued > 0, totalRecipients: queued, sent: 0, failed: 0,
        errors: missing ? [`${missing} had no earlier message from this rule to copy, so they were left out.`] : [],
        leftOut: p.plan.leftOut, dashboardId: p.scope.key,
      });
    }

    // One retry per original run: runs of a series can differ in template and values.
    const byRun = new Map<string, Recipient[]>();
    for (const r of p.plan.send) byRun.set(r.campaignId, [...(byRun.get(r.campaignId) ?? []), r]);

    let sent = 0, failed = 0, totalRecipients = 0;
    const errors: string[] = [];
    let seriesKey: string | null = null;
    for (const [runId, people] of byRun) {
      const run = await getCampaign(runId);
      if (!run) { errors.push("An original send could not be found."); continue; }
      const series = run.series && isSeriesKey(run.series) ? run.series : `retry-${run.id.replace(/-/g, "").slice(0, 12)}`;
      if (!run.series) {
        // The original joins the entry so History shows it and its retries as one row.
        const { error } = await db().from("wa_campaigns").update({ series }).eq("id", run.id);
        if (error) { errors.push(`Could not group the retry with the original: ${error.message}`); continue; }
      }
      seriesKey = seriesKey ?? series;
      // Each person's own template values, as they were queued the first time.
      // Asked 200 at a time: the numbers travel in the URL.
      const varsBy = new Map<string, string[] | null>();
      for (let i = 0; i < people.length; i += 200) {
        const { data: queued } = await db().from("wa_send_queue").select("phone, variables").eq("campaign_id", run.id).in("phone", people.slice(i, i + 200).map(x => x.phone));
        for (const q of (queued ?? []) as { phone: string; variables: string[] | null }[]) varsBy.set(q.phone, q.variables);
      }
      try {
        const r = await runBroadcast({
          mode: "recipients",
          recipients: people.map(x => ({ phone: x.phone, name: x.name, ...(varsBy.get(x.phone)?.length ? { variables: varsBy.get(x.phone)! } : {}) })),
          name: `${(run.name ?? run.templateName).replace(/ · retry$/, "")} · retry`,
          templateName: run.templateName,
          languageCode: run.languageCode,
          variables: run.variables,
          headerImageUrl: run.headerImageUrl,
          channelId: run.channelId,
          replyFlowId: run.replyFlowId,
          series,
        }, { recipientsLeft: await trialRecipientsLeft(callerTenantId()) });
        sent += r.sent ?? 0; failed += r.failed ?? 0; totalRecipients += r.totalRecipients ?? 0;
        if (r.error) errors.push(r.error);
      } catch (e) {
        errors.push(e instanceof BroadcastError ? e.message : errorMessage(e));
      }
    }
    void logActivity(await currentUser(), "broadcast.retry_failed", `${p.scope.info.name}: ${totalRecipients} retried${p.segment === "failed" ? "" : ` (${p.segment})`}`);
    return NextResponse.json({
      success: errors.length === 0 || sent > 0 || totalRecipients > 0,
      totalRecipients, sent, failed, errors, leftOut: p.plan.leftOut,
      // Where the dashboard now lives: the shared History entry.
      dashboardId: seriesKey ? `series:${seriesKey}` : null,
    });
  } catch (err) {
    return NextResponse.json({ success: false, ...errorBody(err) }, { status: 500 });
  }
});

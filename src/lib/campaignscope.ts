// What one campaign dashboard covers: one campaign, or one History series
// ("series:<key>", e.g. series:fee-reminders) read as one campaign over all its
// runs. Shared by the funnel, the recipient list and "Retry failed".
import { getCampaign, listSeriesRuns } from "./store";
import { historyRow, isRetrySeriesKey, isSeriesKey, summariseSeries } from "./series";

export type Scope = {
  /** Which dashboard this is: "series:<key>" or the campaign id. A broadcast's own result choice is kept under it. */
  key: string;
  ids: string[];
  repliedSince: string;
  /** A campaign and its retries: every person counted once, by their best result. */
  retryGroup: boolean;
  info: { name: string; templateName: string; sentOn: string; status: string; totalRecipients: number; series: boolean };
};

// What a dashboard covers. "series:<key>" (e.g. series:fee-reminders) is the
// one History entry for a recurring sender: every run, read as one campaign.
export async function scopeFor(id: string): Promise<Scope | null> {
  if (id.startsWith("series:")) {
    const key = id.slice("series:".length);
    if (!isSeriesKey(key)) return null;
    const runs = await listSeriesRuns(key);   // newest first
    if (!runs.length) return null;
    const s = summariseSeries(runs.map(r => historyRow(r, undefined)))[0];
    const first = runs[runs.length - 1], latest = runs[0];
    return {
      key: `series:${key}`,
      ids: runs.map(r => r.id),
      repliedSince: first.sentAt ?? first.createdAt,
      retryGroup: isRetrySeriesKey(key),
      info: { name: s.name ?? key, templateName: s.templateName, sentOn: latest.sentAt ?? latest.createdAt, status: s.status, totalRecipients: s.totalRecipients, series: true },
    };
  }
  const campaign = await getCampaign(id);
  if (!campaign) return null;
  // A retried broadcast: the original's page shows its retries too, as one campaign.
  if (campaign.series && isRetrySeriesKey(campaign.series)) return scopeFor(`series:${campaign.series}`);
  const sentOn = campaign.sentAt ?? campaign.createdAt;
  return {
    key: campaign.id,
    ids: [campaign.id],
    repliedSince: sentOn,
    retryGroup: false,
    info: { name: campaign.name ?? campaign.templateName, templateName: campaign.templateName, sentOn, status: campaign.status, totalRecipients: campaign.totalRecipients, series: false },
  };
}


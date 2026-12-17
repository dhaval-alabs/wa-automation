// Stop a broadcast that has not finished: one scheduled for later, or one still
// working through its queue (a broadcast paced over several days can run for a
// week, so there has to be a way to halt it). Nobody still waiting is sent to;
// what already went out stays in the log.
//
// No "stopped" status exists (wa_campaigns.status is checked by the database),
// so a stopped broadcast ends as draft (nothing went out) or sent / partial
// (some did), with "Stopped by …" in its summary.

import { db } from "./supabase";
import { ownRows } from "./tenantfilter";
import { logCounts } from "./store";
import { BUSINESS_TZ } from "./businessclock";
import { tzLabel } from "./businesslocale";

export type StopResult = { ok: true; cancelled: number; status: string; summary: string } | { ok: false; error: string; status: number };

export async function stopBroadcast(campaignId: string, actor: string, now = new Date()): Promise<StopResult> {
  // ownRows: the id comes from a request; it must be the caller's own campaign.
  const { data: c, error } = await ownRows(db().from("wa_campaigns").select("id, status, sent_count, failed_count")).eq("id", campaignId).maybeSingle();
  if (error) return { ok: false, error: error.message, status: 500 };
  if (!c) return { ok: false, error: "Broadcast not found.", status: 404 };
  if (c.status !== "scheduled" && c.status !== "sending") {
    return { ok: false, error: "Only a broadcast that is scheduled or still sending can be stopped.", status: 409 };
  }
  const tz = BUSINESS_TZ();   // the business's own time zone (businesslocale.ts)
  const when = `${now.toLocaleString("en-IN", { timeZone: tz, dateStyle: "medium", timeStyle: "short" })} ${tzLabel(tz)}`;

  // Everyone still waiting is taken out of the queue. A chunk already handed to
  // Meta when this runs finishes; nothing after it starts.
  const { data: dropped, error: qErr } = await ownRows(db().from("wa_send_queue").update({ status: "cancelled", processed_at: now.toISOString() }))
    .eq("campaign_id", campaignId).eq("status", "pending").select("id");
  if (qErr) return { ok: false, error: qErr.message, status: 500 };
  const cancelled = dropped?.length ?? 0;

  // Unreadable: decide from the campaign's last numbers rather than fail the Stop.
  const counts = await logCounts(campaignId).catch(() => null);
  const known = counts ?? { sent: Number(c.sent_count ?? 0), failed: Number(c.failed_count ?? 0) };
  const status = known.sent + known.failed === 0 ? "draft" : known.failed > 0 ? "partial" : "sent";
  const summary = c.status === "scheduled" && known.sent === 0
    ? `Stopped by ${actor} on ${when}, before it started.`
    : `Stopped by ${actor} on ${when}. ${cancelled.toLocaleString("en-IN")} not sent.`;
  const { error: uErr } = await ownRows(db().from("wa_campaigns").update({ status, scheduled_for: null, error_summary: summary }))
    .eq("id", campaignId).in("status", ["scheduled", "sending"]);
  if (uErr) return { ok: false, error: uErr.message, status: 500 };
  return { ok: true, cancelled, status, summary };
}

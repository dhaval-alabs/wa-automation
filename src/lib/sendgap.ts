// Shadow-send detection: is this number sending messages the portal did not send?
//
// This is the check that would have caught 14 Sep 2026 on the day, whatever the
// mechanism. The attacker had their own app on the WABA, so nothing they sent
// passed through our code, our logs, or our rate limits — the only place the
// traffic existed was Meta's own counter. Meta recorded 5,449 sends. The portal
// had sent 340. Nobody compared the two, so the first anyone knew of it was the
// restriction banner the next morning.
//
// The comparison is:
//     unexplained = what Meta says went out  −  what we can account for
//
// "What we can account for" is both send paths: conversation replies
// (wa_conv_messages, role=assistant) and broadcast sends (wa_send_log, joined
// to its campaign's channel). Counting only the first looks like a 14× breach
// every time a real broadcast goes out — the August campaigns in this account
// did exactly that in testing.
//
// DAY BOUNDARIES: Meta buckets its analytics in the WABA's own timezone, not
// UTC, so bucketing our rows by UTC date silently compares yesterday's Meta
// against today's ours. Rather than map Meta's timezone_id enum, each bucket's
// own start/end epoch is used as the window for our count, which is exact and
// needs no timezone at all.
//
// THRESHOLDS: measured against this account, 10 Aug – 15 Sep 2026.
//   +91 95555 25908 tracked Meta at ratio 1.0 EVERY day, gap 0 to ±2.
//   +91 95552 19007 runs noisier — ratio 1.2–4.3, gap up to 88 — because not
//   every send on it originates here.
//   The incident was ratio 16.0, gap 5,109.
// So a gap over 200 AND a ratio of 5 or more sits well clear of the observed
// noise floor while still catching an attack an order of magnitude smaller than
// the real one. Both are settings, because a busier account will move.

import { db } from "./supabase";
import { getSetting } from "./store";

export const DEFAULT_MIN_GAP = 200;
export const DEFAULT_MIN_RATIO = 5;

export interface Bucket { start: number; end: number; sent: number }

export interface GapVerdict {
  /** No reference day exists at all yet — genuinely brand new number. */
  skipped: boolean;
  day: string;
  metaSent: number;
  accounted: number;
  gap: number;
  /** Infinity when we accounted for nothing at all and Meta counted sends. */
  ratio: number;
  alert: boolean;
  /**
   * Meta's analytics returned NO data points at all — not even a zero-sent
   * bucket — for the whole requested range. Measured on this account:
   * low-volume numbers (Pooja Singh, Pooja rawat) get literally no data_points
   * key back from Meta once their real volume is near zero, so waiting for
   * "a complete day" never resolves. This flag distinguishes that from the
   * normal case so the fallback comparison (against our own logs for the most
   * recent UTC day) gets its own honest wording instead of pretending it's a
   * Meta-confirmed zero.
   */
  metaDataMissing: boolean;
}

// The most recent bucket that has actually finished. A partial day always looks
// like a deficit (Meta lags) or a surplus, and either way it is not evidence.
export function lastCompleteBucket(buckets: Bucket[], now = Date.now()): Bucket | null {
  const done = buckets.filter(b => b.end * 1000 <= now);
  return done.length ? done.reduce((a, b) => (b.end > a.end ? b : a)) : null;
}

export function judge(metaSent: number, accounted: number, minGap: number, minRatio: number): { gap: number; ratio: number; alert: boolean } {
  const gap = metaSent - accounted;
  const ratio = accounted > 0 ? metaSent / accounted : metaSent > 0 ? Infinity : 1;
  return { gap, ratio, alert: gap >= minGap && ratio >= minRatio };
}

async function countReplies(channelId: string, fromIso: string, toIso: string): Promise<number> {
  const { count } = await db().from("wa_conv_messages")
    .select("id", { count: "exact", head: true })
    .eq("channel_id", channelId).eq("role", "assistant")
    .gte("created_at", fromIso).lt("created_at", toIso);
  return count ?? 0;
}

async function countBroadcasts(channelId: string, fromIso: string, toIso: string): Promise<number> {
  const { data: camps } = await db().from("wa_campaigns").select("id").eq("channel_id", channelId);
  const ids = (camps ?? []).map((c: { id: string }) => c.id);
  if (!ids.length) return 0;
  const { count } = await db().from("wa_send_log")
    .select("id", { count: "exact", head: true })
    .in("campaign_id", ids)
    .gte("sent_at", fromIso).lt("sent_at", toIso);
  return count ?? 0;
}

// How many sends the portal can account for in this window, across both paths.
export async function accountedSends(channelId: string, startEpoch: number, endEpoch: number): Promise<number> {
  const from = new Date(startEpoch * 1000).toISOString(), to = new Date(endEpoch * 1000).toISOString();
  const [replies, broadcasts] = await Promise.all([
    countReplies(channelId, from, to),
    countBroadcasts(channelId, from, to),
  ]);
  return replies + broadcasts;
}

export async function compareSends(channelId: string, buckets: Bucket[], now = Date.now()): Promise<GapVerdict> {
  const b = lastCompleteBucket(buckets, now);
  if (b) {
    const minGap = await getSetting<number>("sendgap_min_gap", DEFAULT_MIN_GAP);
    const minRatio = await getSetting<number>("sendgap_min_ratio", DEFAULT_MIN_RATIO);
    const accounted = await accountedSends(channelId, b.start, b.end);
    const { gap, ratio, alert } = judge(b.sent, accounted, minGap, minRatio);
    return { skipped: false, day: new Date(b.start * 1000).toISOString().slice(0, 10), metaSent: b.sent, accounted, gap, ratio, alert, metaDataMissing: false };
  }

  // Meta gave back no data points at all — not one day in the requested range,
  // however quiet, got a bucket. Waiting for "the next complete day" would
  // never resolve on a genuinely low-volume number, so fall back to what WE
  // show for the most recent complete UTC day instead of staying silent
  // forever. There is no Meta-side timezone boundary to align to here, because
  // there is no Meta data at all — UTC midnight is as good a reference as any.
  const dayEnd = Math.floor(now / 86_400_000) * 86_400;
  const dayStart = dayEnd - 86_400;
  if (dayStart <= 0) return { skipped: true, day: "", metaSent: 0, accounted: 0, gap: 0, ratio: 1, alert: false, metaDataMissing: false };
  const accounted = await accountedSends(channelId, dayStart, dayEnd);
  return {
    skipped: false,
    day: new Date(dayStart * 1000).toISOString().slice(0, 10),
    metaSent: 0, accounted, gap: -accounted, ratio: accounted > 0 ? 0 : 1,
    // Meta reporting nothing is never evidence FOR a hijack — only Meta
    // reporting MORE than we accounted for is. It can be evidence of a
    // reporting lag worth a human glance, which the caller surfaces as warn.
    alert: false,
    metaDataMissing: true,
  };
}

export function describeGap(v: GapVerdict): string {
  if (v.skipped) return "no complete day to compare yet";
  if (v.metaDataMissing) {
    return v.accounted === 0
      ? `${v.day}: no messages sent on either side — nothing to compare`
      : `${v.day}: we show ${v.accounted} sent but Meta's analytics report no data at all for this WABA — likely a reporting lag, not evidence of a problem`;
  }
  const r = v.ratio === Infinity ? "∞" : v.ratio.toFixed(1);
  return v.alert
    ? `${v.gap} SENDS THIS PORTAL DID NOT MAKE on ${v.day} — Meta counted ${v.metaSent}, we can account for ${v.accounted} (${r}×). Something else is sending as this number.`
    : `${v.day}: Meta ${v.metaSent} vs ${v.accounted} accounted (${r}×)`;
}

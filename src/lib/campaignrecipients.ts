// One campaign (or one History series) seen per PERSON: their best status,
// when it was sent, delivered and read, and why it failed. Feeds the recipient
// list, the "time to delivered / read" figures and "Retry failed" on the
// campaign dashboard.
//
// WhatsApp statuses are cumulative (read ⊃ delivered ⊃ sent), and one person can
// have several log rows (a series has many runs; a status update can add a
// row), so the rows are collapsed per person on the last ten digits, keeping
// the best status, exactly as the funnel counts them (store.bestStatusPerPhone).

import { db } from "./supabase";
import { pageAll, idChunks } from "./pagedselect";
import { explainSendFailure } from "./sendfailure";

export type RecipientStatus = "read" | "delivered" | "sent" | "failed" | "skipped";
const RANK: Record<string, number> = { read: 4, delivered: 3, sent: 2, failed: 1, skipped: 0 };

export interface LogRow {
  campaign_id: string;
  phone: string;
  recipient_name: string | null;
  status: string;
  error_detail: string | null;
  sent_at: string | null;
  delivered_at: string | null;
  read_at: string | null;
}

export interface Recipient {
  phone: string;
  name: string;
  status: RecipientStatus;
  sentAt: string | null;
  deliveredAt: string | null;
  readAt: string | null;
  /** For a failure: Meta's own text, and what it means. */
  error: string | null;
  reason: string | null;
  fix: string | null;
  retryable: boolean;
  /** The campaign (run) the best status came from: a retry sends that run's values. */
  campaignId: string;
}

const last10 = (p: string) => (p || "").replace(/\D/g, "").slice(-10);
const time = (v: string | null | undefined) => (v ? Date.parse(v) : NaN);

/**
 * Why a recipient was held back, in plain words. Skips are our choice, not a
 * failure (whatsapp.ts writes the reason per person): History used to show a
 * bare "skipped" and nobody could tell that 2,369 people simply had no
 * marketing opt-in on record.
 */
export function explainSkip(detail: string | null | undefined): { reason: string; fix: string } {
  const d = (detail ?? "").trim().toLowerCase();
  if (d === "no opt-in on record") return {
    reason: "Held back: this person hasn't agreed to promotional messages (no opt-in on record).",
    fix: "If they did agree, add them to a list in Contacts and use Record opt-in, then Send again to the Skipped group.",
  };
  if (d === "opted out") return { reason: "Held back: this person opted out of your messages.", fix: "Nothing to do. They asked not to be contacted." };
  if (d === "opt-in check failed") return {
    reason: "Held back: their opt-in couldn't be checked at send time.",
    fix: "Use Send again on the Skipped group in a few minutes.",
  };
  if (!d) return { reason: "Held back before sending; no reason was recorded.", fix: "" };
  return { reason: `Held back: ${(detail ?? "").trim()}.`, fix: "" };
}

/** Pure: log rows → one entry per person, best status first wins. */
export function collapseRecipients(rows: LogRow[]): Recipient[] {
  const by = new Map<string, Recipient>();
  for (const r of rows) {
    const key = last10(r.phone);
    if (!key) continue;
    const status = (r.status in RANK ? r.status : "failed") as RecipientStatus;
    const cur = by.get(key);
    const better = !cur || RANK[status] > RANK[cur.status]
      // Same status: keep the newer row (a retry's failure replaces the first).
      || (RANK[status] === RANK[cur.status] && (time(r.sent_at) || 0) > (time(cur.sentAt) || 0));
    if (!better) {
      // Timestamps from a later receipt on the same person still count.
      if (cur && !cur.deliveredAt && r.delivered_at) cur.deliveredAt = r.delivered_at;
      if (cur && !cur.readAt && r.read_at) cur.readAt = r.read_at;
      continue;
    }
    const failed = status === "failed";
    const ex = failed ? explainSendFailure(r.error_detail)
      : status === "skipped" ? { ...explainSkip(r.error_detail), retryable: false }
      : null;
    by.set(key, {
      phone: r.phone, name: (r.recipient_name ?? "").trim(), status,
      sentAt: r.sent_at, deliveredAt: r.delivered_at ?? cur?.deliveredAt ?? null, readAt: r.read_at ?? cur?.readAt ?? null,
      error: failed ? (r.error_detail ?? null) : null,
      reason: ex?.reason ?? null, fix: ex?.fix ?? null, retryable: ex?.retryable ?? false,
      campaignId: r.campaign_id,
    });
  }
  return [...by.values()];
}

export interface Timing {
  avgToDeliveredMs: number | null;
  avgToReadMs: number | null;
  medianToReadMs: number | null;
  deliveredSamples: number;
  readSamples: number;
}

/** How long, from sending, until delivered and until read. Only people with both times count. */
export function timingOf(recipients: Recipient[]): Timing {
  const toDel: number[] = [], toRead: number[] = [];
  for (const r of recipients) {
    const s = time(r.sentAt);
    if (!Number.isFinite(s)) continue;
    const d = time(r.deliveredAt), rd = time(r.readAt);
    if (Number.isFinite(d) && d >= s) toDel.push(d - s);
    if (Number.isFinite(rd) && rd >= s) toRead.push(rd - s);
  }
  const avg = (xs: number[]) => (xs.length ? Math.round(xs.reduce((a, b) => a + b, 0) / xs.length) : null);
  const median = (xs: number[]) => {
    if (!xs.length) return null;
    const s = [...xs].sort((a, b) => a - b);
    return s.length % 2 ? s[(s.length - 1) / 2] : Math.round((s[s.length / 2 - 1] + s[s.length / 2]) / 2);
  };
  return { avgToDeliveredMs: avg(toDel), avgToReadMs: avg(toRead), medianToReadMs: median(toRead), deliveredSamples: toDel.length, readSamples: toRead.length };
}

/** Every log row for these campaigns, paged past PostgREST's 1,000-row cap. */
export async function loadLogRows(campaignIds: string[]): Promise<LogRow[]> {
  const out: LogRow[] = [];
  for (const part of idChunks(campaignIds)) {
    out.push(...await pageAll<LogRow>(() => {
      const q = db().from("wa_send_log").select("campaign_id, phone, recipient_name, status, error_detail, sent_at, delivered_at, read_at");
      return (part.length === 1 ? q.eq("campaign_id", part[0]) : q.in("campaign_id", part)).order("id") as never;
    }, { label: "campaign_recipients" }));
  }
  return out;
}

export interface RetryPlan {
  /** People to send again, each with the run their failure came from. */
  send: Recipient[];
  /** Failed but left out, by reason (not on WhatsApp, stopped marketing, opted out since). */
  leftOut: { reason: string; count: number }[];
}

/** Who "Retry failed" sends to: failed people whose failure a retry can fix, and who have not opted out since. */
export function retryPlan(recipients: Recipient[], optedOutLast10: Set<string>): RetryPlan {
  const send: Recipient[] = [];
  const left = new Map<string, number>();
  for (const r of recipients) {
    if (r.status !== "failed") continue;
    if (optedOutLast10.has(last10(r.phone))) { left.set("Opted out since", (left.get("Opted out since") ?? 0) + 1); continue; }
    if (!r.retryable) { const k = r.reason ?? "Can't be retried"; left.set(k, (left.get(k) ?? 0) + 1); continue; }
    send.push(r);
  }
  return { send, leftOut: [...left].map(([reason, count]) => ({ reason, count })).sort((a, b) => b.count - a.count) };
}

/**
 * "Retry in this campaign" for one group on History's "Send again to the people
 * who…" card. Failed: the Retry failed rule (only failures a retry can fix).
 * The other groups: everyone whose BEST result is that group, minus anyone who
 * opted out since. Each keeps the run their best result came from.
 */
export function retryPlanFor(recipients: Recipient[], segment: string, optedOutLast10: Set<string>, lastInboundLast10?: Map<string, string>): RetryPlan {
  if (segment === "failed") return retryPlan(recipients, optedOutLast10);
  const want = SEGMENT_STATUS[segment];
  if (!want) return { send: [], leftOut: [] };
  const send: Recipient[] = [];
  let optedOut = 0, replied = 0;
  for (const r of recipients) {
    if (r.status !== want) continue;
    if (optedOutLast10.has(last10(r.phone))) { optedOut++; continue; }
    if (want === "read" && repliedAfterSend(r, lastInboundLast10)) { replied++; continue; }
    send.push(r);
  }
  const leftOut: { reason: string; count: number }[] = [];
  if (replied) leftOut.push({ reason: "Already replied", count: replied });
  if (optedOut) leftOut.push({ reason: "Opted out since", count: optedOut });
  return { send, leftOut };
}

/**
 * "Read it but didn't reply" must not include people who did: someone whose
 * chat heard from them after this was sent (the Replies card's own rule).
 * lastInboundLast10: last ten digits → the chat's last_inbound_at.
 */
function repliedAfterSend(r: Recipient, lastInboundLast10?: Map<string, string>): boolean {
  const inbound = lastInboundLast10?.get(last10(r.phone));
  return !!inbound && !!r.sentAt && time(inbound) > time(r.sentAt);
}

/** A page of the list, filtered by status and a search on name or number. */
export function pageRecipients(all: Recipient[], opts: { status?: string | null; q?: string | null; offset?: number; limit?: number }) {
  const q = (opts.q ?? "").trim().toLowerCase();
  const qDigits = q.replace(/\D/g, "");
  const order: Record<RecipientStatus, number> = { failed: 0, skipped: 1, sent: 2, delivered: 3, read: 4 };
  const filtered = all
    .filter(r => !opts.status || opts.status === "all" || r.status === opts.status)
    .filter(r => !q || r.name.toLowerCase().includes(q) || (qDigits.length >= 3 && r.phone.replace(/\D/g, "").includes(qDigits)))
    .sort((a, b) => order[a.status] - order[b.status] || (time(b.sentAt) || 0) - (time(a.sentAt) || 0));
  const offset = Math.max(0, opts.offset ?? 0), limit = Math.min(200, Math.max(1, opts.limit ?? 50));
  const counts: Record<string, number> = { all: all.length, read: 0, delivered: 0, sent: 0, failed: 0, skipped: 0 };
  for (const r of all) counts[r.status]++;
  return { total: filtered.length, counts, rows: filtered.slice(offset, offset + limit) };
}

/** CSV for download. Values that a spreadsheet would treat as a formula are made inert. */
export function recipientsCsv(rows: Recipient[]): string {
  const cell = (v: string | null | undefined) => {
    let s = String(v ?? "");
    if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const head = ["Name", "Phone", "Status", "Sent at", "Delivered at", "Read at", "Why it failed", "What to do", "WhatsApp error"];
  return [head.join(","), ...rows.map(r => [r.name, r.phone, r.status, r.sentAt, r.deliveredAt, r.readAt, r.reason, r.fix, r.error].map(cell).join(","))].join("\n") + "\n";
}

/**
 * "Why N failed": failed PEOPLE grouped by Meta's text for their latest failure,
 * so the reasons add up to the failed count everywhere else on the page. A
 * person who failed and then went through on a retry is not here.
 */
export function failureReasonsOf(recipients: Recipient[]): { reason: string; count: number }[] {
  const by = new Map<string, number>();
  for (const r of recipients) {
    if (r.status !== "failed") continue;
    const reason = (r.error ?? "").trim() || "Unknown (no reason recorded)";
    by.set(reason, (by.get(reason) ?? 0) + 1);
  }
  return [...by].map(([reason, count]) => ({ reason, count })).sort((a, b) => b.count - a.count);
}

const SEGMENT_STATUS: Record<string, RecipientStatus> = { read: "read", delivered_not_read: "delivered", sent_not_delivered: "sent", failed: "failed" };

/** Who a Smart retargeting segment reaches: people whose BEST result is that segment, minus anyone opted out. */
export function segmentRecipients(recipients: Recipient[], segment: string, optedOutLast10: Set<string>, lastInboundLast10?: Map<string, string>): { phone: string; fullName: string }[] {
  const want = SEGMENT_STATUS[segment];
  if (!want) return [];
  return recipients
    .filter(r => r.status === want && !optedOutLast10.has(last10(r.phone)) && !(want === "read" && repliedAfterSend(r, lastInboundLast10)))
    .map(r => ({ phone: r.phone, fullName: r.name }));
}

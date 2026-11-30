// Broadcasts that belong together, shown in History as ONE entry.
//
// A sender that fires many small broadcasts — the fee-reminder sheet sends one
// every time students are added or changed — used to put a new row in History
// for each, burying everything else under it. Such broadcasts carry a `series`
// key; History folds every run of a series into one row whose numbers are the
// sum of its runs, and opening it shows ONE dashboard over all of them
// (campaigns/series:<key>/funnel). The runs themselves are never listed.
//
// Each run stays its own campaign on purpose. The send queue holds a phone at
// most once per campaign (unique (campaign_id, phone), plus phonesAlreadySent
// before every chunk) — the guard against the August duplicate sends. Folding
// runs into one campaign would make a student's second reminder (new amount,
// new due date) a "duplicate" and silently drop it.

import type { BatchDeliveryStats, Campaign } from "./store";

export const SERIES_KEY = /^[a-z0-9][a-z0-9-]{0,59}$/;

export function isSeriesKey(v: unknown): v is string {
  return typeof v === "string" && SERIES_KEY.test(v);
}

/**
 * The group "Retry failed" makes (campaigns/[id]/retry-failed): an original and
 * its retries. Unlike a recurring sender's runs, it reads as the ORIGINAL
 * broadcast: its name, its place in History, its recipients, with the people a
 * retry fixed no longer counted as failed.
 */
export function isRetrySeriesKey(v: unknown): v is string {
  return typeof v === "string" && /^retry-[0-9a-f]{12}$/.test(v);
}

/** What History shows for one campaign (stored counts, plus live receipts when the view exists). */
export interface HistoryRow {
  id: string;
  name: string | null;
  templateName: string;
  status: string;
  totalRecipients: number;
  sentCount: number;
  failedCount: number;
  createdAt: string;
  series?: string | null;
  attempted?: number; accepted?: number; delivered?: number; read?: number; failed?: number; skipped?: number;
  scheduledFor?: string;   // a broadcast still to start
  note?: string;           // its latest status line, or how it was stopped
}

/** A campaign as History shows it: stored counts, plus live receipts when the view exists. */
export function historyRow(c: Campaign, s: BatchDeliveryStats | undefined): HistoryRow {
  const row: HistoryRow = {
    id: c.id, name: c.name, templateName: c.templateName, status: c.status,
    totalRecipients: c.totalRecipients, sentCount: c.sentCount, failedCount: c.failedCount,
    createdAt: c.createdAt, series: c.series,
    // A broadcast still to start or still going out: when it starts, and its
    // latest note ("1,200 queued. Today's 2,000 sent — resumes at 10:00
    // tomorrow."), so History says what it is waiting for. And a stopped one.
    ...(c.status === "scheduled" && c.scheduledFor ? { scheduledFor: c.scheduledFor } : {}),
    ...((c.status === "scheduled" || c.status === "sending" || /^Stopped by /.test(c.errorSummary ?? "")) && c.errorSummary ? { note: c.errorSummary } : {}),
  };
  return s
    ? { ...row, attempted: s.attempted, accepted: s.accepted, delivered: s.delivered, read: s.read, failed: s.failed, skipped: s.skipped }
    : row;
}

export interface SeriesRow extends HistoryRow {
  series: string;
  runs: number;
  /** A retried broadcast: how many people were sent it again. */
  retried?: number;
}

/** "Fee reminders · 28 Oct 2026, 10:20 AM" → "Fee reminders": a run's name without its timestamp. */
export function seriesDisplayName(runName: string | null, key: string): string {
  const base = (runName ?? "").split(" · ")[0].trim();
  return base || key.replace(/-/g, " ").replace(/^./, c => c.toUpperCase());
}

const LIVE = ["attempted", "accepted", "delivered", "read", "failed", "skipped"] as const;

/**
 * One row per series: counts summed over every run, dated by the latest run.
 * Live delivery numbers are summed only when every run has them, so a partial
 * sum is never passed off as the whole.
 */
export function summariseSeries(runs: HistoryRow[]): SeriesRow[] {
  const groups = new Map<string, HistoryRow[]>();
  for (const r of runs) {
    if (!r.series) continue;
    groups.set(r.series, [...(groups.get(r.series) ?? []), r]);
  }
  const out: SeriesRow[] = [];
  for (const [key, group] of groups) {
    if (isRetrySeriesKey(key)) { out.push(retriedRow(key, group)); continue; }
    const sorted = [...group].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    const latest = sorted[0];
    const live = sorted.every(r => r.attempted !== undefined);
    const sum = (k: keyof HistoryRow) => sorted.reduce((n, r) => n + (Number(r[k]) || 0), 0);
    out.push({
      id: `series:${key}`,
      series: key,
      name: seriesDisplayName(latest.name, key),
      templateName: latest.templateName,
      // Still going out if any run is; otherwise however the latest run ended.
      status: sorted.some(r => r.status === "sending") ? "sending" : latest.status,
      totalRecipients: sum("totalRecipients"),
      sentCount: sum("sentCount"),
      failedCount: sum("failedCount"),
      createdAt: latest.createdAt,
      runs: sorted.length,
      ...(live ? Object.fromEntries(LIVE.map(k => [k, sum(k)])) : {}),
    });
  }
  return out.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

/**
 * An original and its retries, as the original. Every retry recipient had
 * failed in an earlier run (retryPlan sends only those), so each one takes a
 * failure off the count and adds their new outcome: failed = all failures −
 * people retried; attempted = all attempts − people retried; the rest add up.
 */
function retriedRow(key: string, group: HistoryRow[]): SeriesRow {
  const sorted = [...group].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  const original = sorted[0];
  const retries = sorted.slice(1);
  const live = sorted.every(r => r.attempted !== undefined);
  const sum = (rows: HistoryRow[], k: keyof HistoryRow) => rows.reduce((n, r) => n + (Number(r[k]) || 0), 0);
  const retried = sum(retries, "totalRecipients");
  const retriedLive = live ? sum(retries, "attempted") : retried;
  return {
    id: `series:${key}`,
    series: key,
    name: original.name,
    templateName: original.templateName,
    status: sorted.some(r => r.status === "sending") ? "sending" : sorted.some(r => r.status === "scheduled") ? "scheduled" : original.status,
    totalRecipients: original.totalRecipients,
    sentCount: sum(sorted, "sentCount"),
    failedCount: Math.max(0, sum(sorted, "failedCount") - retried),
    createdAt: original.createdAt,
    runs: sorted.length,
    retried,
    ...(original.note ? { note: original.note } : {}),
    ...(original.scheduledFor ? { scheduledFor: original.scheduledFor } : {}),
    ...(live ? {
      attempted: Math.max(0, sum(sorted, "attempted") - retriedLive),
      accepted: sum(sorted, "accepted"), delivered: sum(sorted, "delivered"), read: sum(sorted, "read"),
      failed: Math.max(0, sum(sorted, "failed") - retriedLive), skipped: sum(sorted, "skipped"),
    } : {}),
  };
}

/**
 * A campaign with recipients still in the queue can't be deleted from History:
 * hiding it would hide a send that is going out. Shared by the delete and the
 * screen, which offers no checkbox for one.
 */
export const UNDELETABLE_STATUSES: readonly string[] = ["scheduled", "sending"];

/** Rows per page of History. */
export const HISTORY_PAGE_SIZE = 20;

export type HistorySlot<P, S> = { plain: P } | { series: S };

/**
 * One page of History, with series rows placed among ordinary broadcasts by date.
 *
 * Ordinary broadcasts are paged in the database; series rows are few and are
 * summarised in full. Each series knows `plainNewer`, how many ordinary
 * broadcasts are newer than its latest run, which fixes its place: series j
 * (newest first) sits at j + plainNewer, and ordinary broadcast i sits at
 * i + (series that are newer than it). So the page needs ordinary broadcasts
 * from index max(0, offset - series.length) only, never the whole history.
 *
 * `plain` are the ordinary broadcasts from index `plainStart` on, newest first.
 */
export function historyPage<P, S>(
  plain: P[], plainStart: number,
  series: { item: S; plainNewer: number }[],
  offset: number, limit: number,
): HistorySlot<P, S>[] {
  const placed: { at: number; slot: HistorySlot<P, S> }[] = [];
  series.forEach((s, j) => placed.push({ at: j + s.plainNewer, slot: { series: s.item } }));
  plain.forEach((p, k) => {
    const i = plainStart + k;
    placed.push({ at: i + series.filter(s => s.plainNewer <= i).length, slot: { plain: p } });
  });
  return placed.filter(p => p.at >= offset && p.at < offset + limit).sort((a, b) => a.at - b.at).map(p => p.slot);
}

/** The page asked for in `?page=`, as a whole number from 1. */
export function pageParam(raw: string | null): number {
  const n = Math.floor(Number(raw));
  return Number.isFinite(n) && n >= 1 ? n : 1;
}

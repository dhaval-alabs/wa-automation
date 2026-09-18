// The portal's own copy of its ad history.
//
// Meta is not a permanent record of your own advertising. Three separate things
// take ad data away, and none of them announces itself:
//
//   • a hard 37-month cliff — a time range starting earlier returns error #3018
//     and no data at all, not a shortened window
//   • auto-archiving — act_<id>/campaigns omits ARCHIVED, so a campaign leaves
//     the list while Meta still holds its numbers
//   • deletion — the campaign is gone from the edge, and with it any way to say
//     what the spend belonged to
//
// So every few hours the portal copies what Meta reports into wa_ads_daily at
// DAILY grain, and reads fall back to that copy for anything Meta no longer
// returns. Daily is the grain that matters: any window can be rebuilt from days,
// and re-capturing a day is an upsert, which is what makes the snapshot safe to
// repeat while Meta is still restating attribution.
//
// What is deliberately NOT stored: `results`, `ctr` and `cpc`. Results depends
// on which action counts as the result — a mapping that has already been
// corrected once in pickResult — so the raw `actions` array is kept and the
// mapping applied on read, which improves the whole archive retroactively.
// ctr and cpc are ratios: a window's ctr is not the mean of its days' ctrs, so
// they are derived from summed clicks/impressions/spend.

import { db } from "./supabase";
import { getSetting, setSetting } from "./store";
import { pageAll } from "./pagedselect";
import { fetchDailyInsights, campaignStatuses, pickResult, deliveryFor, type AdCampaign, type DatePreset, type DailyInsightRow } from "./ads";

export const LEVELS = ["campaign", "adset", "ad"] as const;
export type AdLevel = (typeof LEVELS)[number];

// Meta keeps restating attribution for weeks after the fact, so a snapshot
// re-reads a trailing window rather than only yesterday. 28 days is Meta's own
// longest standard attribution window; anything shorter freezes numbers that
// were still moving.
const RESTATEMENT_DAYS = 28;
const SNAPSHOT_EVERY_MS = 6 * 60 * 60_000;

// Meta's own limit, confirmed by error #3018 on this account. Asking for more
// gets nothing back, so a backfill must not try.
export const META_RETENTION_MONTHS = 37;

function ymd(d: Date): string { return d.toISOString().slice(0, 10); }
function daysAgo(n: number): string { return ymd(new Date(Date.now() - n * 86_400_000)); }

export interface SnapshotResult {
  stored: number;
  levels: Partial<Record<AdLevel, number>>;
  since: string;
  until: string;
  errors: string[];
}

// Copy a window of Meta's daily insights into wa_ads_daily.
//
// Upsert on (level, entity_id, day), so running this twice over the same window
// costs rows-written and nothing else. A level that fails is reported and the
// others still land — a partial archive beats none, and the error says which.
export async function snapshotAds(
  accountId: string,
  opts: { since?: string; until?: string; levels?: readonly AdLevel[]; currency?: string } = {},
): Promise<SnapshotResult> {
  const since = opts.since ?? daysAgo(RESTATEMENT_DAYS);
  const until = opts.until ?? daysAgo(0);
  const levels = opts.levels ?? LEVELS;
  const out: SnapshotResult = { stored: 0, levels: {}, since, until, errors: [] };
  if (!accountId) { out.errors.push("No ad account connected."); return out; }

  // One cheap call, reused across levels: gives a campaign's CURRENT status, so
  // a stored row can say "this was archived" rather than going quiet.
  const statuses = await campaignStatuses(accountId).catch(() => new Map());

  for (const level of levels) {
    const r = await fetchDailyInsights(accountId, level, since, until);
    if (!r.ok) { out.errors.push(`${level}: ${r.error ?? "failed"}`); continue; }
    const rows = r.rows.map(row => toRow(accountId, row, statuses, opts.currency));
    let written = 0;
    // Chunked so one oversized request cannot fail the whole window.
    for (let i = 0; i < rows.length; i += 500) {
      const chunk = rows.slice(i, i + 500);
      const { error } = await db().from("wa_ads_daily")
        .upsert(chunk, { onConflict: "tenant_id,level,entity_id,day" });
      if (error) { out.errors.push(`${level}: ${error.message}`); break; }
      written += chunk.length;
    }
    out.levels[level] = written;
    out.stored += written;
  }
  await setSetting("ads_archive_last", { at: new Date().toISOString(), since, until, stored: out.stored });
  return out;
}

function toRow(
  accountId: string,
  row: DailyInsightRow,
  statuses: Map<string, { name: string; status: string; objective: string }>,
  currency?: string,
): Record<string, unknown> {
  const meta = row.campaignId ? statuses.get(row.campaignId) : undefined;
  return {
    account_id: accountId,
    level: row.level,
    entity_id: row.entityId,
    day: row.day,
    // Meta's own name for the row wins; the campaign lookup only fills a gap,
    // because an insights row for a deleted entity has no name of its own.
    name: row.name || (row.level === "campaign" ? meta?.name : null) || null,
    objective: row.objective || meta?.objective || null,
    status: row.level === "campaign" ? (meta?.status ?? null) : null,
    campaign_id: row.campaignId,
    adset_id: row.adsetId,
    currency: currency ?? null,
    spend: row.spend,
    impressions: row.impressions,
    clicks: row.clicks,
    reach: row.reach,
    actions: row.actions,
  };
}

// ── Reading it back ──────────────────────────────────────────────────────────

type StoredRow = {
  entity_id: string; day: string; name: string | null; objective: string | null;
  status: string | null; spend: string | number; impressions: number; clicks: number;
  actions: { action_type: string; value: string }[] | null;
};

// Sum a window's stored days into one row per entity.
//
// pageAll rather than a plain select: 28 campaigns × 90 days is already past
// PostgREST's 1,000-row ceiling, and a truncated sum reads as a real number
// rather than an error — the worst possible failure for a spend total.
export async function storedWindow(
  accountId: string,
  level: AdLevel,
  since: string,
  until: string,
): Promise<AdCampaign[]> {
  const rows = await pageAll<StoredRow>(
    () => db().from("wa_ads_daily")
      .select("entity_id, day, name, objective, status, spend, impressions, clicks, actions")
      .eq("account_id", accountId).eq("level", level)
      .gte("day", since).lte("day", until)
      .order("day", { ascending: true }),
    { label: `adsArchive:${level}` },
  ).catch(() => [] as StoredRow[]);

  const agg = new Map<string, {
    name: string; objective: string; status: string;
    spend: number; impressions: number; clicks: number;
    actions: Map<string, number>; lastDay: string;
  }>();

  for (const r of rows) {
    let a = agg.get(r.entity_id);
    if (!a) {
      a = { name: r.name ?? r.entity_id, objective: r.objective ?? "", status: r.status ?? "UNKNOWN", spend: 0, impressions: 0, clicks: 0, actions: new Map(), lastDay: r.day };
      agg.set(r.entity_id, a);
    }
    // Latest day wins for the descriptive fields — a rename should read as the
    // current name, not whatever it was called on day one of the window.
    if (r.day >= a.lastDay) {
      a.lastDay = r.day;
      if (r.name) a.name = r.name;
      if (r.objective) a.objective = r.objective;
      if (r.status) a.status = r.status;
    }
    a.spend += Number(r.spend ?? 0) || 0;
    a.impressions += Number(r.impressions ?? 0) || 0;
    a.clicks += Number(r.clicks ?? 0) || 0;
    for (const act of r.actions ?? []) {
      a.actions.set(act.action_type, (a.actions.get(act.action_type) ?? 0) + (Number(act.value) || 0));
    }
  }

  return [...agg.entries()].map(([id, a]) => {
    const actions = [...a.actions.entries()].map(([action_type, v]) => ({ action_type, value: String(v) }));
    const result = pickResult(a.objective, actions);
    const convs = actions.find(x => x.action_type.includes("messaging_conversation_started"));
    return {
      id,
      name: a.name,
      effectiveStatus: a.status,
      delivery: deliveryFor(a.status),
      objective: a.objective.replace(/^OUTCOME_/, ""),
      dailyBudget: null,                          // a budget is current state, not history
      spend: Math.round(a.spend * 100) / 100,
      impressions: a.impressions,
      clicks: a.clicks,
      // Derived, never averaged — see the note at the top of this file.
      ctr: a.impressions ? (a.clicks / a.impressions) * 100 : 0,
      cpc: a.clicks ? a.spend / a.clicks : 0,
      conversations: Number(convs?.value ?? 0),
      results: result.count,
      resultLabel: result.label,
    };
  }).sort((x, y) => y.spend - x.spend);
}

// Campaigns the archive knows about that Meta's live list did not return.
//
// This is the whole payoff: a campaign deleted in Ads Manager, or aged past 37
// months, still shows its spend and results instead of the money simply
// disappearing from every total the portal reports.
export async function missingFromLive(
  accountId: string,
  liveIds: Iterable<string>,
  since: string,
  until: string,
): Promise<AdCampaign[]> {
  const live = new Set(liveIds);
  const stored = await storedWindow(accountId, "campaign", since, until);
  return stored.filter(c => !live.has(c.id) && (c.spend > 0 || c.impressions > 0));
}

export interface ArchiveStats {
  rows: number;
  campaigns: number;
  earliestDay: string | null;
  latestDay: string | null;
  lastCaptureAt: string | null;
  lastCaptureStored: number | null;
}

// What the archive holds, for the "your own copy" strip in the Ads tab. An
// archive nobody can see the state of is an archive nobody trusts.
export async function archiveStats(accountId: string): Promise<ArchiveStats> {
  const last = await getSetting<{ at?: string; stored?: number }>("ads_archive_last", {});
  const base: ArchiveStats = {
    rows: 0, campaigns: 0, earliestDay: null, latestDay: null,
    lastCaptureAt: last.at ?? null, lastCaptureStored: last.stored ?? null,
  };
  try {
    const { count } = await db().from("wa_ads_daily")
      .select("id", { count: "exact", head: true }).eq("account_id", accountId);
    base.rows = count ?? 0;
    if (!base.rows) return base;
    const [{ data: oldest }, { data: newest }] = await Promise.all([
      db().from("wa_ads_daily").select("day").eq("account_id", accountId).order("day", { ascending: true }).limit(1),
      db().from("wa_ads_daily").select("day").eq("account_id", accountId).order("day", { ascending: false }).limit(1),
    ]);
    base.earliestDay = (oldest?.[0] as { day: string } | undefined)?.day ?? null;
    base.latestDay = (newest?.[0] as { day: string } | undefined)?.day ?? null;
    const { count: camps } = await db().from("wa_ads_daily")
      .select("id", { count: "exact", head: true }).eq("account_id", accountId).eq("level", "campaign");
    base.campaigns = camps ?? 0;
  } catch {
    return base;      // table not migrated — the Ads tab must still render
  }
  return base;
}

// ── Backfill + cron ──────────────────────────────────────────────────────────

// Capture everything Meta will still hand over. Worth running once, now: the
// oldest month of history falls off the 37-month cliff every month, and once it
// does no amount of asking brings it back.
export async function backfillAds(accountId: string, months = META_RETENTION_MONTHS - 1): Promise<SnapshotResult> {
  const capped = Math.min(months, META_RETENTION_MONTHS - 1);
  const since = new Date();
  since.setMonth(since.getMonth() - capped);
  return snapshotAds(accountId, { since: ymd(since), until: daysAgo(0) });
}

export async function drainAdsSnapshot(): Promise<{ ran: boolean; stored: number; reason?: string }> {
  const { getAdsAccountId } = await import("./ads");
  const accountId = await getAdsAccountId();
  if (!accountId) return { ran: false, stored: 0, reason: "no ad account connected" };
  if ((await getSetting<boolean>("ads_archive_enabled", false)) !== true) {
    return { ran: false, stored: 0, reason: "disabled" };
  }
  const last = await getSetting<{ at?: string }>("ads_archive_last", {});
  if (last.at && Date.now() - Date.parse(last.at) < SNAPSHOT_EVERY_MS) {
    return { ran: false, stored: 0, reason: "throttled" };
  }
  const r = await snapshotAds(accountId);
  if (r.errors.length) console.error(JSON.stringify({ tag: "ads_archive", errors: r.errors }));
  return { ran: true, stored: r.stored };
}

// Rebuild the date window a preset means, in the account's own terms, so a
// stored window lines up with the live one it is merged into.
export function presetRange(preset: DatePreset): { since: string; until: string } {
  const days = preset === "today" ? 1 : preset === "last_30d" ? 30 : 7;
  return { since: daysAgo(days - 1), until: daysAgo(0) };
}

import { NextResponse } from "next/server";
import { listCampaignPage, countCampaignsNewerThan, listSeriesRuns, batchDeliveryStats, deleteCampaigns } from "@/lib/store";
import { historyRow, summariseSeries, historyPage, pageParam, HISTORY_PAGE_SIZE, isRetrySeriesKey, type PersonCounts } from "@/lib/series";
import { personCountsFor } from "@/lib/campaignrecipients";
import { currentUser, requireRoleAdmin } from "@/lib/auth";
import { logActivity } from "@/lib/team";
import { scoped } from "@/lib/routescope";
import { errorBody } from "@/lib/plainerror";
import { sendProgress } from "@/lib/sendprogress";

export const dynamic = "force-dynamic";

// GET ?page=N — one page of batches plus their live delivery rollup, so the
// batch view can show delivery/read/failure RATES without opening each
// campaign. Stats come from one aggregate query (view 0069); pre-migration
// they're absent and the UI falls back to the campaign row's own stored counts.
//
// Runs of a series (e.g. the fee-reminder sheet) come back as ONE row each,
// summed across runs (src/lib/series.ts), placed among the batches by the date
// of their latest run.
export const GET = scoped(async (req: Request) => {
  try {
    const page = pageParam(new URL(req.url).searchParams.get("page"));
    const offset = (page - 1) * HISTORY_PAGE_SIZE;

    const runs = await listSeriesRuns();
    const series = summariseSeries(runs.map(c => historyRow(c, undefined)));
    const plainNewer = await Promise.all(series.map(s => countCampaignsNewerThan(s.createdAt)));
    const plainStart = Math.max(0, offset - series.length);
    const { rows: plain, total } = await listCampaignPage(plainStart, offset + HISTORY_PAGE_SIZE - plainStart);
    const slots = historyPage(plain, plainStart, series.map((s, j) => ({ item: s, plainNewer: plainNewer[j] })), offset, HISTORY_PAGE_SIZE);

    // Live numbers only for what is on this page — for a series, all its runs.
    const shownSeries = new Set(slots.flatMap(s => ("series" in s ? [s.series.series] : [])));
    const shownRuns = runs.filter(r => r.series && shownSeries.has(r.series));
    // A sent-again entry counts PEOPLE, once each, by their best result, as its
    // own page does (series.ts retriedRow). Unreadable → its runs' messages added up.
    const retryKeys = [...shownSeries].filter(isRetrySeriesKey);
    const [stats, counted] = await Promise.all([
      batchDeliveryStats([...slots.flatMap(s => ("plain" in s ? [s.plain.id] : [])), ...shownRuns.map(r => r.id)]),
      Promise.all(retryKeys.map(k => personCountsFor(shownRuns.filter(r => r.series === k).map(r => r.id)).catch(() => null))),
    ]);
    const people = new Map<string, PersonCounts>();
    retryKeys.forEach((k, i) => { if (counted[i]) people.set(k, counted[i]); });
    const rows = slots.map(s => ("plain" in s
      ? historyRow(s.plain, stats.get(s.plain.id))
      : summariseSeries(shownRuns.filter(r => r.series === s.series.series).map(r => historyRow(r, stats.get(r.id))), people)[0]));

    // Rows with messages still queued get a progress bar. Asked of every row on
    // the page, not just "sending" ones: a run's status can read done while its
    // queue is still draining (the Christmas offer, 9 Dec 2026). A series asks
    // only of its runs from the last 30 days; older ones have long finished.
    const recent = Date.now() - 30 * 24 * 3600_000;
    const progress = await Promise.all(slots.map(s => {
      const ids = "plain" in s
        ? [s.plain.id]
        : shownRuns.filter(r => r.series === s.series.series && Date.parse(r.createdAt) > recent).map(r => r.id);
      return ids.length ? sendProgress(ids).catch(() => null) : Promise.resolve(null);
    }));

    return NextResponse.json({
      campaigns: rows.map((r, i) => (progress[i] ? { ...r, progress: progress[i] } : r)),
      page,
      pageSize: HISTORY_PAGE_SIZE,
      total: total + series.length,
      // Tells the UI whether rates are trustworthy or it's showing stored counts.
      hasDeliveryStats: stats.size > 0,
    });
  } catch (err) {
    return NextResponse.json({ ...errorBody(err) }, { status: 500 });
  }
});

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_DELETE = 100;

// DELETE { ids } — remove batches from History (admins only). Hidden, not
// erased: the send log and links stay, so delivery totals and contact
// timelines are unchanged (0114). A batch still scheduled or sending is
// refused, and says why.
export const DELETE = scoped(async (req: Request) => {
  if (!(await requireRoleAdmin())) return NextResponse.json({ error: "Only an admin can delete campaigns." }, { status: 403 });
  let ids: unknown;
  try { ids = ((await req.json()) as { ids?: unknown }).ids; } catch { return NextResponse.json({ error: "Invalid JSON" }, { status: 400 }); }
  if (!Array.isArray(ids) || ids.length === 0 || ids.length > MAX_DELETE || !ids.every(id => typeof id === "string" && UUID.test(id))) {
    return NextResponse.json({ error: `ids must be 1–${MAX_DELETE} campaign ids.` }, { status: 400 });
  }
  try {
    const result = await deleteCampaigns([...new Set(ids as string[])]);
    if (result.deleted.length) {
      logActivity(await currentUser(), "campaigns.delete", `${result.deleted.length} from History: ${result.deleted.map(d => d.label).join(", ")}`);
    }
    return NextResponse.json(result);
  } catch (err) {
    return NextResponse.json({ ...errorBody(err) }, { status: 500 });
  }
});

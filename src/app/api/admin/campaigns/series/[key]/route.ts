import { NextResponse } from "next/server";
import { listSeriesRuns, batchDeliveryStats } from "@/lib/store";
import { historyRow, isSeriesKey, summariseSeries, pageParam, HISTORY_PAGE_SIZE } from "@/lib/series";
import { errorMessage } from "@/lib/errors";
import { scoped } from "@/lib/routescope";

export const dynamic = "force-dynamic";

// GET ?page=N — one series: its totals (summed across every run) and one page
// of its runs, newest first. Each run opens the ordinary campaign dashboard,
// with its recipients.
export const GET = scoped(async (req: Request, { params }: { params: Promise<{ key: string }> }) => {
  const { key } = await params;
  if (!isSeriesKey(key)) return NextResponse.json({ error: "Unknown series" }, { status: 404 });
  try {
    const runs = await listSeriesRuns(key);
    if (!runs.length) return NextResponse.json({ error: "Unknown series" }, { status: 404 });
    const stats = await batchDeliveryStats(runs.map(r => r.id));
    const rows = runs.map(r => historyRow(r, stats.get(r.id)));
    const page = pageParam(new URL(req.url).searchParams.get("page"));
    const offset = (page - 1) * HISTORY_PAGE_SIZE;
    return NextResponse.json({
      series: summariseSeries(rows)[0],
      runs: rows.slice(offset, offset + HISTORY_PAGE_SIZE),
      page,
      pageSize: HISTORY_PAGE_SIZE,
      total: rows.length,
      hasDeliveryStats: stats.size > 0,
    });
  } catch (err) {
    return NextResponse.json({ error: errorMessage(err) }, { status: 500 });
  }
});

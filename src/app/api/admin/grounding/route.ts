import { NextResponse } from "next/server";
import { requireAdmin, requireRoleAdmin } from "@/lib/auth";
import { listGroundingAudits, groundingStats } from "@/lib/store";
import { parseRange, rangeDays } from "@/lib/analytics-range";
import { scoped } from "@/lib/routescope";

export const dynamic = "force-dynamic";

// GET ?range=7d|14d|30d|90d|all — the grounding health panel: recent flagged
// (likely-hallucinated) replies + aggregate deferral/flag rates over the chosen
// window, so it follows the dashboard's range instead of being pinned at 7 days
// while every card beside it shows something else. Read-only; safe to poll.
export const GET = scoped(async (req: Request) => {
  if (!(await requireAdmin())) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (!(await requireRoleAdmin())) return NextResponse.json({ error: "Admins only" }, { status: 403 });
  const range = parseRange(new URL(req.url).searchParams.get("range"));
  // null days = all time. A very large day count is the same query with no
  // practical lower bound, and keeps groundingStats' signature unchanged.
  const days = rangeDays(range) ?? 36500;
  const [flagged, stats] = await Promise.all([
    listGroundingAudits({ limit: 50, onlyFlagged: true }).catch(() => []),
    groundingStats(days).catch(() => ({ deferred: 0, flagged: 0, audited: 0 })),
  ]);
  return NextResponse.json({ flagged, stats, range });
});

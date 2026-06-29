import { NextResponse } from "next/server";
import { requireAdmin } from "@/lib/auth";
import { listGroundingAudits, groundingStats } from "@/lib/store";

export const dynamic = "force-dynamic";

// GET — the grounding health panel: recent flagged (likely-hallucinated) replies
// + aggregate deferral/flag rates. Read-only; safe to poll.
export async function GET() {
  if (!(await requireAdmin())) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const [flagged, stats] = await Promise.all([
    listGroundingAudits({ limit: 50, onlyFlagged: true }).catch(() => []),
    groundingStats(7).catch(() => ({ deferred: 0, flagged: 0, audited: 0 })),
  ]);
  return NextResponse.json({ flagged, stats });
}

import { NextRequest, NextResponse } from "next/server";
import { requireRoleAdmin } from "@/lib/auth";
import { getDripAnalytics } from "@/lib/sequences";
import { errorMessage } from "@/lib/errors";
import { scoped } from "@/lib/routescope";

export const dynamic = "force-dynamic";

// GET — analytics and performance metrics for drip sequences.
// Query params:
//   sequenceId – optional specific sequence uuid, or "all" (default)
//   range      – date window ("all", "today", "7d", "14d", "30d", "90d");
//                "today" is the BUSINESS day (IST), not the UTC one
//   status     – enrollment status ("all", "active", "completed", "stopped", "failed")
//   platform   – "all", "whatsapp", "instagram"
export const GET = scoped(async (req: NextRequest) => {
  if (!(await requireRoleAdmin())) return NextResponse.json({ error: "Admins only" }, { status: 403 });
  try {
    const url = new URL(req.url);
    const sequenceId = url.searchParams.get("sequenceId") || undefined;
    const range = url.searchParams.get("range") || undefined;
    const status = url.searchParams.get("status") || undefined;
    const platform = url.searchParams.get("platform") || undefined;

    const analytics = await getDripAnalytics({
      sequenceId,
      range,
      status,
      platform,
    });

    return NextResponse.json(analytics);
  } catch (err) {
    return NextResponse.json({ error: errorMessage(err) }, { status: 500 });
  }
});

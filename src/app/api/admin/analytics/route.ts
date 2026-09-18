import { NextResponse } from "next/server";
import { getAnalytics } from "@/lib/store";
import { errorMessage } from "@/lib/errors";
import { parseRange } from "@/lib/analytics-range";
import { scoped } from "@/lib/routescope";

export const dynamic = "force-dynamic";

// GET ?range=7d|14d|30d|90d|all — dashboard aggregates over the chosen window.
// Degrades to zeros + notice when the DB is unreachable.
export const GET = scoped(async (req: Request) => {
  // An unrecognised range falls back rather than 400ing: a stale bookmark or a
  // client sending a range this build doesn't have must still render a dashboard.
  const range = parseRange(new URL(req.url).searchParams.get("range"));
  try {
    return NextResponse.json({ analytics: await getAnalytics(range) });
  } catch (err) {
    const message = errorMessage(err);
    return NextResponse.json({
      analytics: null,
      notice: `Could not load analytics: ${message}`,
    });
  }
});

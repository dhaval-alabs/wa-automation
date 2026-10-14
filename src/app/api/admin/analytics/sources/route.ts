import { NextResponse } from "next/server";
import { parseRange } from "@/lib/analytics-range";
import { getLeadSources } from "@/lib/leadsources";
import { errorMessage } from "@/lib/errors";
import { scoped } from "@/lib/routescope";

export const dynamic = "force-dynamic";
export const maxDuration = 30;

// GET ?range=7d|14d|30d|90d|all — where this window's conversations came from.
//
// Its own route rather than part of /analytics: this one pages the contacts
// and conversations tables, and the main dashboard should not wait on it. The
// panel fetches it when it renders.
export const GET = scoped(async (req: Request) => {
  const range = parseRange(new URL(req.url).searchParams.get("range"));
  try {
    return NextResponse.json({ sources: await getLeadSources(range) });
  } catch (err) {
    // getLeadSources already degrades to zeros; this is the belt for anything
    // thrown before it (a bad range, a dead client). A panel that errors must
    // not take the dashboard down with it.
    return NextResponse.json({ error: errorMessage(err) }, { status: 500 });
  }
});

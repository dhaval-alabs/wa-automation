import { NextResponse } from "next/server";
import { keyScoped } from "@/lib/routescope";
import { resolveApiKey } from "@/lib/apikeys";
import { broadcastStatuses, parseStatusQuery } from "@/lib/broadcaststatus";
import { errorBody } from "@/lib/plainerror";

export const dynamic = "force-dynamic";

// GET /api/broadcast/status — where broadcasts sent through the API stand, per
// person, in plain words: Waiting / Sent / Delivered / Read / Failed / Skipped,
// each with what it means.
//   ?campaignId=<id>  (repeat for several, at most 50)
//   ?series=<key>&days=<1-30, default 7>  (every run of a series, e.g. fee-reminders)
// Auth: the same key as POST /api/broadcast (broadcast scope). Only the key's
// own business's broadcasts are ever read.
export const GET = keyScoped("broadcast", async (req: Request) => {
  // keyScoped proved the key; read it again for its business. No business: refuse.
  const principal = await resolveApiKey(req, "broadcast");
  if (!principal?.tenantId) return NextResponse.json({ success: false, error: "Unauthorized" }, { status: 401 });
  const q = parseStatusQuery(new URL(req.url));
  if ("error" in q) return NextResponse.json({ success: false, error: q.error }, { status: 400 });
  try {
    return NextResponse.json({ success: true, campaigns: await broadcastStatuses(principal.tenantId, q) });
  } catch (err) {
    console.error("[broadcast/status]", err instanceof Error ? err.message : "error");
    return NextResponse.json({ success: false, ...errorBody(err) }, { status: 500 });
  }
});

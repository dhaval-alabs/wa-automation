import { NextResponse } from "next/server";
import { scoped } from "@/lib/routescope";
import { currentUser, requireAdmin } from "@/lib/auth";
import { logActivity } from "@/lib/team";
import { stopBroadcast } from "@/lib/broadcaststop";
import { listSeriesRuns } from "@/lib/store";
import { isRetrySeriesKey } from "@/lib/series";
import { errorBody } from "@/lib/plainerror";

export const dynamic = "force-dynamic";

// POST — stop a scheduled or still-sending broadcast (broadcaststop.ts). Same
// bar as sending one: anyone who can send a broadcast can stop it.
export const POST = scoped(async (_req: Request, { params }: { params: Promise<{ id: string }> }) => {
  if (!(await requireAdmin())) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const id = decodeURIComponent((await params).id);
  // A retried broadcast is one History row: Stop stops every run of it still
  // scheduled or going out (the paced original, a retry in progress).
  if (id.startsWith("series:")) {
    const key = id.slice("series:".length);
    if (!isRetrySeriesKey(key)) return NextResponse.json({ error: "Broadcast not found." }, { status: 404 });
    const who = await currentUser();
    const live = (await listSeriesRuns(key)).filter(r => r.status === "scheduled" || r.status === "sending");
    if (!live.length) return NextResponse.json({ error: "Nothing in this broadcast is still going out." }, { status: 409 });
    let cancelled = 0;
    const errors: string[] = [];
    for (const run of live) {
      const r = await stopBroadcast(run.id, who?.name || who?.email || "an admin");
      if (r.ok) cancelled += r.cancelled; else errors.push(r.error);
    }
    logActivity(who, "broadcast.stop", `${id} → ${cancelled} not sent`);
    if (errors.length && !cancelled) return NextResponse.json({ ...errorBody(errors[0]) }, { status: 409 });
    return NextResponse.json({ ok: true, cancelled, summary: `Stopped. ${cancelled.toLocaleString("en-IN")} still waiting will not get it.` });
  }
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) return NextResponse.json({ error: "Broadcast not found." }, { status: 404 });
  const who = await currentUser();
  const r = await stopBroadcast(id, who?.name || who?.email || "an admin");
  if (!r.ok) return NextResponse.json({ ...errorBody(r.error) }, { status: r.status });
  logActivity(who, "broadcast.stop", `${id} → ${r.cancelled} not sent`);
  return NextResponse.json(r);
});

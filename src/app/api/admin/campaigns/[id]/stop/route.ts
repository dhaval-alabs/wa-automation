import { NextResponse } from "next/server";
import { scoped } from "@/lib/routescope";
import { currentUser, requireAdmin } from "@/lib/auth";
import { logActivity } from "@/lib/team";
import { stopBroadcast } from "@/lib/broadcaststop";

export const dynamic = "force-dynamic";

// POST — stop a scheduled or still-sending broadcast (broadcaststop.ts). Same
// bar as sending one: anyone who can send a broadcast can stop it.
export const POST = scoped(async (_req: Request, { params }: { params: Promise<{ id: string }> }) => {
  if (!(await requireAdmin())) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const id = decodeURIComponent((await params).id);
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) return NextResponse.json({ error: "Broadcast not found." }, { status: 404 });
  const who = await currentUser();
  const r = await stopBroadcast(id, who?.name || who?.email || "an admin");
  if (!r.ok) return NextResponse.json({ error: r.error }, { status: r.status });
  logActivity(who, "broadcast.stop", `${id} → ${r.cancelled} not sent`);
  return NextResponse.json(r);
});

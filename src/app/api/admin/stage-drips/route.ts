import { NextResponse } from "next/server";
import { requireRoleAdmin, currentUser } from "@/lib/auth";
import { getStageDrips, setStageDrips, type StageDrip } from "@/lib/stagedrips";
import { logActivity } from "@/lib/team";
import { scoped } from "@/lib/routescope";

export const dynamic = "force-dynamic";

// GET — the LSQ-stage → sequence map (read by the Sequences tab panel).
export const GET = scoped(async () => {
  return NextResponse.json({ drips: await getStageDrips() });
});

// POST { drips: [{ stage, sequenceId }] } — replace the map. Admins only.
export const POST = scoped(async (req: Request) => {
  if (!(await requireRoleAdmin())) return NextResponse.json({ error: "Admins only" }, { status: 403 });
  let body: { drips?: StageDrip[] };
  try { body = await req.json(); } catch { return NextResponse.json({ error: "Invalid JSON" }, { status: 400 }); }
  if (!Array.isArray(body.drips)) return NextResponse.json({ error: "drips array required" }, { status: 400 });
  await setStageDrips(body.drips);
  logActivity(await currentUser(), "stagedrips.save", `${body.drips.length} rule(s)`);
  return NextResponse.json({ drips: await getStageDrips() });
});

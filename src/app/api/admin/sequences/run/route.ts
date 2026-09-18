import { NextResponse } from "next/server";
import { requireRoleAdmin, currentUser } from "@/lib/auth";
import { drainSequences } from "@/lib/sequences";
import { logActivity } from "@/lib/team";
import { errorMessage } from "@/lib/errors";
import { scoped } from "@/lib/routescope";

export const maxDuration = 60;
export const dynamic = "force-dynamic";

// POST — process all due sequence steps right now (same work the 5-minute cron
// does). Lets you verify a drip end-to-end without waiting for, or depending on,
// the scheduler. Admin only.
export const POST = scoped(async () => {
  if (!(await requireRoleAdmin())) return NextResponse.json({ error: "Admins only" }, { status: 403 });
  try {
    const processed = await drainSequences(200);
    logActivity(await currentUser(), "sequence.run", `processed ${processed} due step(s)`);
    return NextResponse.json({ processed });
  } catch (err) {
    return NextResponse.json({ error: errorMessage(err) }, { status: 500 });
  }
});

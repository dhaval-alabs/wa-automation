import { NextResponse } from "next/server";
import { requireAdmin, currentUser } from "@/lib/auth";
import { visibleChannelIds } from "@/lib/teams";
import { getBoard } from "@/lib/pipeline";
import { scoped } from "@/lib/routescope";
import { errorBody } from "@/lib/plainerror";

export const dynamic = "force-dynamic";

// GET — the Kanban board: stages + every contact on it (with chat snippet).
export const GET = scoped(async () => {
  if (!(await requireAdmin())) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  try {
    // Chat snippets only from the viewer's own team's numbers (audit WABA-015).
    return NextResponse.json(await getBoard(500, await visibleChannelIds(await currentUser())));
  } catch (err) {
    return NextResponse.json({ stages: [], cards: [], ...errorBody(err) });
  }
});

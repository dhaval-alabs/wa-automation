import { NextResponse } from "next/server";
import { requireAdmin } from "@/lib/auth";
import { getBoard } from "@/lib/pipeline";
import { scoped } from "@/lib/routescope";
import { errorBody } from "@/lib/plainerror";

export const dynamic = "force-dynamic";

// GET — the Kanban board: stages + every contact on it (with chat snippet).
export const GET = scoped(async () => {
  if (!(await requireAdmin())) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  try {
    return NextResponse.json(await getBoard());
  } catch (err) {
    return NextResponse.json({ stages: [], cards: [], ...errorBody(err) });
  }
});

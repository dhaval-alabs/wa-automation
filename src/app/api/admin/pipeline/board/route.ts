import { NextResponse } from "next/server";
import { requireAdmin } from "@/lib/auth";
import { getBoard } from "@/lib/pipeline";
import { errorMessage } from "@/lib/errors";
import { scoped } from "@/lib/routescope";

export const dynamic = "force-dynamic";

// GET — the Kanban board: stages + every contact on it (with chat snippet).
export const GET = scoped(async () => {
  if (!(await requireAdmin())) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  try {
    return NextResponse.json(await getBoard());
  } catch (err) {
    return NextResponse.json({ stages: [], cards: [], error: errorMessage(err) });
  }
});

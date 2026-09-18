import { NextResponse } from "next/server";
import { requireAdmin, requireRoleAdmin, currentUser } from "@/lib/auth";
import { ensureSeeded, saveStage, deleteStage, reorderStages } from "@/lib/pipeline";
import { logActivity } from "@/lib/team";
import { errorMessage } from "@/lib/errors";
import { scoped } from "@/lib/routescope";

export const dynamic = "force-dynamic";

// GET — the configured stages (seeds a sensible default pipeline on first use).
export const GET = scoped(async () => {
  if (!(await requireAdmin())) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  try {
    return NextResponse.json({ stages: await ensureSeeded() });
  } catch (err) {
    return NextResponse.json({ stages: [], error: errorMessage(err) });
  }
});

// POST — reorder ({ order: [ids] }) OR create/update a single stage.
export const POST = scoped(async (req: Request) => {
  if (!(await requireRoleAdmin())) return NextResponse.json({ error: "Admins only" }, { status: 403 });
  let body: Record<string, unknown>;
  try { body = await req.json(); } catch { return NextResponse.json({ error: "Invalid JSON" }, { status: 400 }); }

  if (Array.isArray(body.order)) {
    try { await reorderStages(body.order as string[]); return NextResponse.json({ success: true }); }
    catch (err) { return NextResponse.json({ error: errorMessage(err) }, { status: 500 }); }
  }

  const name = String(body.name ?? "").trim();
  if (!name) return NextResponse.json({ error: "Stage name is required" }, { status: 400 });
  try {
    const stage = await saveStage({
      id: typeof body.id === "string" ? body.id : undefined,
      name: name.slice(0, 40),
      color: String(body.color ?? "").slice(0, 9) || null,
      lsqStage: String(body.lsqStage ?? "").slice(0, 80) || null,
      onEnterTag: String(body.onEnterTag ?? "").slice(0, 40) || null,
      onEnterSequenceId: (body.onEnterSequenceId as string | null) || null,
      isWon: !!body.isWon,
      isLost: !!body.isLost,
    });
    logActivity(await currentUser(), "settings.save", `pipeline stage "${stage.name}"`);
    return NextResponse.json({ stage });
  } catch (err) {
    return NextResponse.json({ error: `${errorMessage(err)} — make sure migration 0042 is applied` }, { status: 500 });
  }
});

// DELETE — remove a stage (its cards fall off the board; contacts are kept).
export const DELETE = scoped(async (req: Request) => {
  if (!(await requireRoleAdmin())) return NextResponse.json({ error: "Admins only" }, { status: 403 });
  let body: { id?: string };
  try { body = await req.json(); } catch { return NextResponse.json({ error: "Invalid JSON" }, { status: 400 }); }
  if (!body.id) return NextResponse.json({ error: "id required" }, { status: 400 });
  try {
    await deleteStage(body.id);
    logActivity(await currentUser(), "settings.delete", `pipeline stage ${body.id}`);
    return NextResponse.json({ success: true });
  } catch (err) {
    return NextResponse.json({ error: errorMessage(err) }, { status: 500 });
  }
});

import { requireRoleAdmin } from "@/lib/auth";
import { NextResponse } from "next/server";
import { listQuickReplies, createQuickReply, deleteQuickReply } from "@/lib/store";
import { scoped } from "@/lib/routescope";
import { errorBody } from "@/lib/plainerror";

export const dynamic = "force-dynamic";

// GET — all canned responses (used by admin ThreadPanel + CRM chat panel).
export const GET = scoped(async () => {
  try {
    return NextResponse.json({ quickReplies: await listQuickReplies() });
  } catch (err) {
    return NextResponse.json(errorBody(err), { status: 500 });
  }
});

// POST — create/update by shortcut. Body: { shortcut, body }
export const POST = scoped(async (req: Request) => {
  if (!(await requireRoleAdmin())) return NextResponse.json({ error: "Only an admin can change this." }, { status: 403 });
  let body: { shortcut?: string; body?: string };
  try { body = await req.json(); } catch { return NextResponse.json({ error: "Invalid JSON" }, { status: 400 }); }
  if (!body.shortcut?.trim() || !body.body?.trim()) return NextResponse.json({ error: "shortcut and body required" }, { status: 400 });
  try {
    await createQuickReply(body.shortcut, body.body);
    return NextResponse.json({ success: true });
  } catch (err) {
    return NextResponse.json(errorBody(err), { status: 500 });
  }
});

// DELETE — body: { id }
export const DELETE = scoped(async (req: Request) => {
  if (!(await requireRoleAdmin())) return NextResponse.json({ error: "Only an admin can change this." }, { status: 403 });
  let body: { id?: string };
  try { body = await req.json(); } catch { return NextResponse.json({ error: "Invalid JSON" }, { status: 400 }); }
  if (!body.id) return NextResponse.json({ error: "id required" }, { status: 400 });
  try {
    await deleteQuickReply(body.id);
    return NextResponse.json({ success: true });
  } catch (err) {
    return NextResponse.json(errorBody(err), { status: 500 });
  }
});

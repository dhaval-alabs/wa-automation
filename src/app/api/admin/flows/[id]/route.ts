import { NextResponse } from "next/server";
import { getFlow, updateFlow, deleteFlow, type FlowGraph } from "@/lib/flowengine";
import { currentUser, requireRoleAdmin } from "@/lib/auth";
import { logActivity } from "@/lib/team";
import { scoped } from "@/lib/routescope";
import { errorBody } from "@/lib/plainerror";

export const dynamic = "force-dynamic";

export const GET = scoped(async (_req: Request, { params }: { params: Promise<{ id: string }> }) => {
  const { id } = await params;
  try {
    const flow = await getFlow(id);
    if (!flow) return NextResponse.json({ error: "Not found" }, { status: 404 });
    return NextResponse.json({ flow });
  } catch (err) {
    return NextResponse.json(errorBody(err), { status: 500 });
  }
});

// PUT — save builder state. Body: { name?, active?, triggerKeywords?, platform?, channelId?, channelIds?, graph? }
export const PUT = scoped(async (req: Request, { params }: { params: Promise<{ id: string }> }) => {
  if (!(await requireRoleAdmin())) return NextResponse.json({ error: "Only an admin can change this." }, { status: 403 });
  const { id } = await params;
  let body: { name?: string; active?: boolean; triggerKeywords?: string[]; platform?: string; channelId?: string | null; channelIds?: string[]; graph?: FlowGraph };
  try { body = await req.json(); } catch { return NextResponse.json({ error: "Invalid JSON" }, { status: 400 }); }
  try {
    await updateFlow(id, body);
    logActivity(await currentUser(), "flow.save", `${body.name ?? id}${body.active !== undefined ? ` (${body.active ? "active" : "inactive"})` : ""}`);
    return NextResponse.json({ flow: await getFlow(id) });
  } catch (err) {
    return NextResponse.json(errorBody(err), { status: 500 });
  }
});

export const DELETE = scoped(async (_req: Request, { params }: { params: Promise<{ id: string }> }) => {
  if (!(await requireRoleAdmin())) return NextResponse.json({ error: "Only an admin can change this." }, { status: 403 });
  const { id } = await params;
  try {
    await deleteFlow(id);
    logActivity(await currentUser(), "flow.delete", id);
    return NextResponse.json({ success: true });
  } catch (err) {
    return NextResponse.json(errorBody(err), { status: 500 });
  }
});

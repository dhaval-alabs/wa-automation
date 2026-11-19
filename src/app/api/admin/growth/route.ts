import { featureGate } from "@/lib/featuregate";
import { NextResponse } from "next/server";
import { requireRoleAdmin, currentUser } from "@/lib/auth";
import { listGrowthTools, saveGrowthTool, deleteGrowthTool, type GrowthTool, type GrowthKind } from "@/lib/growth";
import { logActivity } from "@/lib/team";
import { errorMessage } from "@/lib/errors";
import { scoped } from "@/lib/routescope";

export const dynamic = "force-dynamic";

export const GET = scoped(async () => {
  if (!(await requireRoleAdmin())) return NextResponse.json({ error: "Admins only" }, { status: 403 });
  try { return NextResponse.json({ tools: await listGrowthTools() }); }
  catch (err) { return NextResponse.json({ tools: [], error: errorMessage(err) }); }
});

export const POST = scoped(async (req: Request) => {
  if (!(await requireRoleAdmin())) return NextResponse.json({ error: "Admins only" }, { status: 403 });
  // Plan gate (entitlements.ts): creating and changing need the plan; reading and deleting do not.
  { const gate = await featureGate("links"); if (gate) return gate; }
  let body: Partial<GrowthTool> & { name?: string; kind?: GrowthKind; slug?: string };
  try { body = await req.json(); } catch { return NextResponse.json({ error: "Invalid JSON" }, { status: 400 }); }
  if (!body.name?.trim() || !body.kind || !body.slug?.trim()) return NextResponse.json({ error: "name, kind and slug are required" }, { status: 400 });
  try {
    const t = await saveGrowthTool({ ...body, name: body.name!, kind: body.kind!, slug: body.slug! });
    logActivity(await currentUser(), "growth.save", t.name);
    return NextResponse.json({ success: true, tool: t });
  } catch (err) { return NextResponse.json({ error: `${errorMessage(err)} — slug may be taken, or migration 0020 not applied` }, { status: 500 }); }
});

export const DELETE = scoped(async (req: Request) => {
  if (!(await requireRoleAdmin())) return NextResponse.json({ error: "Admins only" }, { status: 403 });
  let body: { id?: string };
  try { body = await req.json(); } catch { return NextResponse.json({ error: "Invalid JSON" }, { status: 400 }); }
  if (!body.id) return NextResponse.json({ error: "id required" }, { status: 400 });
  try { await deleteGrowthTool(body.id); return NextResponse.json({ success: true }); }
  catch (err) { return NextResponse.json({ error: errorMessage(err) }, { status: 500 }); }
});

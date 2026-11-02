import { NextResponse } from "next/server";
import { listFunctions, saveFunction, deleteFunction, type AiFunctionParam } from "@/lib/aihub";
import { errorMessage } from "@/lib/errors";
import { scoped } from "@/lib/routescope";
import { requireRoleAdmin } from "@/lib/auth";

export const dynamic = "force-dynamic";

export const GET = scoped(async () => {
  if (!(await requireRoleAdmin())) return NextResponse.json({ error: "Admins only" }, { status: 403 });
  try { return NextResponse.json({ functions: await listFunctions() }); }
  catch (err) { return NextResponse.json({ error: errorMessage(err) }, { status: 500 }); }
});

// POST — create/update a function definition (id present → update).
export const POST = scoped(async (req: Request) => {
  if (!(await requireRoleAdmin())) return NextResponse.json({ error: "Admins only" }, { status: 403 });
  let body: { id?: string; name?: string; description?: string; parameters?: AiFunctionParam[]; webhookUrl?: string; escalate?: boolean; active?: boolean };
  try { body = await req.json(); } catch { return NextResponse.json({ error: "Invalid JSON" }, { status: 400 }); }
  if (!body.name?.trim()) return NextResponse.json({ error: "name required" }, { status: 400 });
  try {
    await saveFunction({ ...body, name: body.name });
    return NextResponse.json({ functions: await listFunctions() });
  } catch (err) { return NextResponse.json({ error: errorMessage(err) }, { status: 500 }); }
});

export const DELETE = scoped(async (req: Request) => {
  if (!(await requireRoleAdmin())) return NextResponse.json({ error: "Admins only" }, { status: 403 });
  let body: { id?: string };
  try { body = await req.json(); } catch { return NextResponse.json({ error: "Invalid JSON" }, { status: 400 }); }
  if (!body.id) return NextResponse.json({ error: "id required" }, { status: 400 });
  try { await deleteFunction(body.id); return NextResponse.json({ success: true }); }
  catch (err) { return NextResponse.json({ error: errorMessage(err) }, { status: 500 }); }
});

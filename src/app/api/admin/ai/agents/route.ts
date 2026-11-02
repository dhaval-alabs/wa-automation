import { NextResponse } from "next/server";
import { listAgents, saveAgent, deleteAgent } from "@/lib/aihub";
import { errorMessage } from "@/lib/errors";
import { isModelAllowed, ALLOWED_CHAT_MODELS } from "@/lib/model-allowlist";
import { scoped } from "@/lib/routescope";
import { requireRoleAdmin } from "@/lib/auth";

export const dynamic = "force-dynamic";

// GET — admins see the full personas (system prompts, models). Everyone else
// gets only what the dashboard's persona list needs: id, name, on/off.
export const GET = scoped(async () => {
  try {
    const agents = await listAgents();
    if (await requireRoleAdmin()) return NextResponse.json({ agents });
    return NextResponse.json({ agents: agents.map(a => ({ id: a.id, name: a.name, active: a.active })) });
  }
  catch (err) { return NextResponse.json({ error: errorMessage(err) }, { status: 500 }); }
});

// POST — create/update an agent (id present → update). Setting active=true
// deactivates all others (one speaking persona at a time).
export const POST = scoped(async (req: Request) => {
  if (!(await requireRoleAdmin())) return NextResponse.json({ error: "Admins only" }, { status: 403 });
  let body: { id?: string; name?: string; description?: string; persona?: string; constraintsText?: string; productInfo?: string; model?: string; active?: boolean };
  try { body = await req.json(); } catch { return NextResponse.json({ error: "Invalid JSON" }, { status: 400 }); }
  if (!body.name?.trim()) return NextResponse.json({ error: "name required" }, { status: 400 });
  // Reject an unapproved model HERE rather than letting it reach the database.
  // The send path also allowlists it and would fall back safely, but a silent
  // fallback means the portal shows a model that is not the one being used —
  // and this field is the widest way to point real spend at an arbitrary model.
  if (body.model?.trim() && !isModelAllowed(body.model, "chat")) {
    return NextResponse.json({
      error: `Model "${body.model.trim()}" is not permitted. Allowed: ${ALLOWED_CHAT_MODELS.join(", ")}.`,
    }, { status: 400 });
  }
  try {
    const agent = await saveAgent({ ...body, name: body.name.trim() });
    return NextResponse.json({ agent });
  } catch (err) { return NextResponse.json({ error: errorMessage(err) }, { status: 500 }); }
});

export const DELETE = scoped(async (req: Request) => {
  if (!(await requireRoleAdmin())) return NextResponse.json({ error: "Admins only" }, { status: 403 });
  let body: { id?: string };
  try { body = await req.json(); } catch { return NextResponse.json({ error: "Invalid JSON" }, { status: 400 }); }
  if (!body.id) return NextResponse.json({ error: "id required" }, { status: 400 });
  try { await deleteAgent(body.id); return NextResponse.json({ success: true }); }
  catch (err) { return NextResponse.json({ error: errorMessage(err) }, { status: 500 }); }
});

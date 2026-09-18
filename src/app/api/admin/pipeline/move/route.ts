import { NextResponse, after } from "next/server";
import { requireAdmin } from "@/lib/auth";
import { moveContact, applyStageEffects } from "@/lib/pipeline";
import { errorMessage } from "@/lib/errors";
import { scoped } from "@/lib/routescope";

export const dynamic = "force-dynamic";

// POST { contactId, stageId } — move a card. The stage update is synchronous
// (instant UI); on-enter automation + LeadSquared sync run after the response.
export const POST = scoped(async (req: Request) => {
  if (!(await requireAdmin())) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  let body: { contactId?: string; stageId?: string | null };
  try { body = await req.json(); } catch { return NextResponse.json({ error: "Invalid JSON" }, { status: 400 }); }
  if (!body.contactId) return NextResponse.json({ error: "contactId required" }, { status: 400 });
  try {
    const stageId = body.stageId || null;
    await moveContact(body.contactId, stageId);
    if (stageId) after(() => applyStageEffects(body.contactId!, stageId));
    return NextResponse.json({ success: true });
  } catch (err) {
    return NextResponse.json({ error: errorMessage(err) }, { status: 500 });
  }
});

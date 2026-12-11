// POST { audience | phones, keys } → { person: { index, name, details } | null }
//
// One person for the Broadcast screen's preview (broadcastpreview.ts): the
// blanks shown with their own first name and saved details. Any signed-in
// sender, like the audience count: the Broadcast screen is every role's.
// Nothing is logged; a read that fails shows no one.
import { NextResponse } from "next/server";
import { scoped } from "@/lib/routescope";
import { requireAdmin } from "@/lib/auth";
import { parsePreviewRequest, previewPerson } from "@/lib/broadcastpreview";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

export const POST = scoped(async (req: Request) => {
  if (!(await requireAdmin())) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  let body: unknown;
  try { body = await req.json(); } catch { return NextResponse.json({ error: "Invalid JSON" }, { status: 400 }); }
  const parsed = parsePreviewRequest(body);
  if (!parsed) return NextResponse.json({ error: "Pick who gets it in step 1." }, { status: 400 });
  try {
    return NextResponse.json({ person: await previewPerson(parsed) });
  } catch {
    return NextResponse.json({ person: null });
  }
});

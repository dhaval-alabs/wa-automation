import { NextResponse } from "next/server";
import { requireRoleAdmin, currentUser } from "@/lib/auth";
import { getCannedTemplates, setCannedTemplates, type Canned } from "@/lib/canned";
import { logActivity } from "@/lib/team";
import { scoped } from "@/lib/routescope";

export const dynamic = "force-dynamic";

// GET — the configured canned templates (RNR, post-call follow-up, …). Read by
// the Live Chat composer (to render one-click buttons) and the Settings editor.
export const GET = scoped(async () => {
  return NextResponse.json({ canned: await getCannedTemplates() });
});

// POST { canned: Canned[] } — replace the list. Admins only.
export const POST = scoped(async (req: Request) => {
  if (!(await requireRoleAdmin())) return NextResponse.json({ error: "Admins only" }, { status: 403 });
  let body: { canned?: Canned[] };
  try { body = await req.json(); } catch { return NextResponse.json({ error: "Invalid JSON" }, { status: 400 }); }
  if (!Array.isArray(body.canned)) return NextResponse.json({ error: "canned array required" }, { status: 400 });
  await setCannedTemplates(body.canned);
  logActivity(await currentUser(), "canned.save", `${body.canned.length} template(s)`);
  return NextResponse.json({ canned: await getCannedTemplates() });
});

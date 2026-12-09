import { NextResponse } from "next/server";
import { listOptouts, addOptout, removeOptout } from "@/lib/store";
import { currentUser, requireRoleAdmin } from "@/lib/auth";
import { logActivity } from "@/lib/team";
import { scoped } from "@/lib/routescope";

export const dynamic = "force-dynamic";

export const GET = scoped(async () => {
  return NextResponse.json({ optouts: await listOptouts() });
});

export const POST = scoped(async (req: Request) => {
  let body: { phone?: string; reason?: string };
  try { body = await req.json(); } catch { return NextResponse.json({ error: "Invalid JSON" }, { status: 400 }); }
  if (!body.phone?.trim()) return NextResponse.json({ error: "phone required" }, { status: 400 });
  await addOptout(body.phone.trim(), body.reason);
  logActivity(await currentUser(), "optout.add", body.phone.trim());
  return NextResponse.json({ success: true });
});

export const DELETE = scoped(async (req: Request) => {
  if (!(await requireRoleAdmin())) return NextResponse.json({ error: "Only an admin can change this." }, { status: 403 });
  let body: { phone?: string };
  try { body = await req.json(); } catch { return NextResponse.json({ error: "Invalid JSON" }, { status: 400 }); }
  if (!body.phone?.trim()) return NextResponse.json({ error: "phone required" }, { status: 400 });
  await removeOptout(body.phone.trim());
  logActivity(await currentUser(), "optout.remove", body.phone.trim());
  return NextResponse.json({ success: true });
});

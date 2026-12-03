import { NextResponse } from "next/server";
import { currentUser, requireRoleAdmin, mayManageAccount } from "@/lib/auth";
import { logActivity } from "@/lib/team";
import { forgetRecovery, recoveryState, startVerification } from "@/lib/recovery";
import { scoped } from "@/lib/routescope";
import { errorBody } from "@/lib/plainerror";

export const dynamic = "force-dynamic";

// Your own recovery number. Signed-in throughout: this is somebody proving a
// phone is theirs, not proving who they are.
export const GET = scoped(async () => {
  const user = await currentUser();
  if (!user) return NextResponse.json({ error: "Sign in first" }, { status: 401 });
  return NextResponse.json(await recoveryState(user.email));
});

// Claim a number and send it a code.
export const POST = scoped(async (req: Request) => {
  const user = await currentUser();
  if (!user) return NextResponse.json({ error: "Sign in first" }, { status: 401 });
  let body: { phone?: string };
  try { body = await req.json(); } catch { return NextResponse.json({ error: "Invalid JSON" }, { status: 400 }); }

  const r = await startVerification(user.email, body.phone ?? "");
  if (!r.ok) return NextResponse.json({ ...errorBody(r.error) }, { status: r.status ?? 400 });
  return NextResponse.json({ sent: true });
});

// Clearing a number is the one action that must not be self-service once it is
// verified: a stolen session could otherwise drop the real number, add the
// attacker's, and keep the account after the password was changed. So a person
// may cancel their own UNVERIFIED claim (which grants nothing anyway), and only
// an admin can clear a verified one — logged, like every other reset.
export const DELETE = scoped(async (req: Request) => {
  const user = await currentUser();
  if (!user) return NextResponse.json({ error: "Sign in first" }, { status: 401 });
  let body: { email?: string } = {};
  try { body = await req.json(); } catch { /* no body — means "mine" */ }

  const target = (body.email ?? "").trim().toLowerCase();
  if (target && target !== user.email.toLowerCase()) {
    if (!(await requireRoleAdmin())) return NextResponse.json({ error: "Admins only" }, { status: 403 });
    // Only accounts in the caller's own workspace (auth.ts, mayManageAccount).
    if (!(await mayManageAccount(target))) return NextResponse.json({ error: "No such member in this workspace" }, { status: 404 });
    await forgetRecovery(target);
    logActivity(user, "auth.recovery.cleared", `cleared the recovery number for ${target}`);
    return NextResponse.json({ success: true });
  }

  const mine = await recoveryState(user.email);
  if (mine.verified && !(await requireRoleAdmin())) {
    return NextResponse.json({ error: "Your recovery number is already set. Ask an admin to clear it." }, { status: 403 });
  }
  await forgetRecovery(user.email);
  logActivity(user, "auth.recovery.removed", "removed their own recovery number");
  return NextResponse.json({ success: true });
});

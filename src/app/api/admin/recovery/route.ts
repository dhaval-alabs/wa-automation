import { NextResponse } from "next/server";
import { currentUser } from "@/lib/auth";
import { logActivity } from "@/lib/team";
import { forgetRecovery, recoveryState, startVerification } from "@/lib/recovery";

export const dynamic = "force-dynamic";

// Your own recovery number. Signed-in throughout: this is somebody proving a
// phone is theirs, not proving who they are.
export async function GET() {
  const user = await currentUser();
  if (!user) return NextResponse.json({ error: "Sign in first" }, { status: 401 });
  return NextResponse.json(await recoveryState(user.email));
}

// Claim a number and send it a code.
export async function POST(req: Request) {
  const user = await currentUser();
  if (!user) return NextResponse.json({ error: "Sign in first" }, { status: 401 });
  let body: { phone?: string };
  try { body = await req.json(); } catch { return NextResponse.json({ error: "Invalid JSON" }, { status: 400 }); }

  const r = await startVerification(user.email, body.phone ?? "");
  if (!r.ok) return NextResponse.json({ error: r.error }, { status: r.status ?? 400 });
  return NextResponse.json({ sent: true });
}

export async function DELETE() {
  const user = await currentUser();
  if (!user) return NextResponse.json({ error: "Sign in first" }, { status: 401 });
  await forgetRecovery(user.email);
  logActivity(user, "auth.recovery.removed", "removed their recovery number");
  return NextResponse.json({ success: true });
}

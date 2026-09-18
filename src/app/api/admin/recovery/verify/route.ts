import { NextResponse } from "next/server";
import { currentUser } from "@/lib/auth";
import { logActivity } from "@/lib/team";
import { confirmVerification } from "@/lib/recovery";
import { scoped } from "@/lib/routescope";

export const dynamic = "force-dynamic";

export const POST = scoped(async (req: Request) => {
  const user = await currentUser();
  if (!user) return NextResponse.json({ error: "Sign in first" }, { status: 401 });
  let body: { code?: string };
  try { body = await req.json(); } catch { return NextResponse.json({ error: "Invalid JSON" }, { status: 400 }); }

  // The attempt cap lives in otp_claim_attempt, under a row lock, so guessing
  // is bounded without anything extra here.
  if (!(await confirmVerification(user.email, body.code ?? ""))) {
    return NextResponse.json({ error: "That code is not right, or it has expired." }, { status: 400 });
  }
  logActivity(user, "auth.recovery.verified", "verified a recovery number");
  return NextResponse.json({ success: true });
});

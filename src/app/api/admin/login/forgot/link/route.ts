import { NextResponse } from "next/server";
import { logActivity } from "@/lib/team";
import { MIN_PASSWORD_LENGTH } from "@/lib/recovery";
import { resetWithLink } from "@/lib/passwordreset";
import { scoped } from "@/lib/routescope";

export const dynamic = "force-dynamic";

// Spend an emailed reset link and set the new password — and stop there.
//
// Same rule as the WhatsApp code (../verify): no session is issued. The person
// signs in afterwards and still owes their second factor, so a mailbox alone
// is not a way into the portal.
export const POST = scoped(async (req: Request) => {
  let body: { token?: string; password?: string };
  try { body = await req.json(); } catch { return NextResponse.json({ error: "Invalid JSON" }, { status: 400 }); }

  const { outcome, email } = await resetWithLink(body.token ?? "", body.password ?? "");
  if (outcome === "weak-password") {
    return NextResponse.json({ error: `Use at least ${MIN_PASSWORD_LENGTH} characters.` }, { status: 400 });
  }
  if (outcome !== "ok") {
    return NextResponse.json({ error: "This reset link has expired or was already used. Ask for a new one from the sign-in page." }, { status: 400 });
  }

  logActivity({ email: email! }, "auth.password.reset", "reset their password with an email link");
  return NextResponse.json({
    success: true,
    message: "Password changed. Sign in with it — you will still be asked for your code or passkey.",
  });
});

import { NextResponse } from "next/server";
import QRCode from "qrcode";
import { currentUser } from "@/lib/auth";
import { logActivity } from "@/lib/team";
import { beginEnrolment, confirmEnrolment, twoFactorStatus } from "@/lib/twofactor";
import { loginThrottle, recordLoginFailure, clearLoginFailures } from "@/lib/loginthrottle";
import { confirmPassword, PASSWORD_THROTTLED, PASSWORD_WRONG } from "@/lib/reauth";
import { scoped } from "@/lib/routescope";
import { errorBody } from "@/lib/plainerror";

export const dynamic = "force-dynamic";

// Your OWN two-factor, from inside the portal (9 Dec 2026). It used to be set
// up only during a password sign-in, so after a reset there was no way to turn
// it back on without signing out. Only ever the signed-in person's account.
// Changing a 2FA that is already on stays an admin reset (twofactor.ts).

export const GET = scoped(async () => {
  const user = await currentUser();
  if (!user) return NextResponse.json({ error: "Sign in first" }, { status: 401 });
  try {
    const s = await twoFactorStatus(user.email);
    return NextResponse.json({ available: s.available, enrolled: s.enrolled, backupRemaining: s.backupRemaining });
  } catch (err) {
    return NextResponse.json(errorBody(err), { status: 503 });
  }
});

// POST { step: "start", password }  → QR code to scan
// POST { step: "confirm", code }     → backup codes, shown once
export const POST = scoped(async (req: Request) => {
  const user = await currentUser();
  if (!user) return NextResponse.json({ error: "Sign in first" }, { status: 401 });
  let body: { step?: string; password?: string; code?: string };
  try { body = await req.json(); } catch { return NextResponse.json({ error: "Invalid JSON" }, { status: 400 }); }

  if (body.step === "start") {
    // The password first: an open session alone must not be able to put its
    // own authenticator on the account (reauth.ts).
    const pw = await confirmPassword(user, body.password ?? "");
    if (pw === "throttled") return NextResponse.json({ error: PASSWORD_THROTTLED }, { status: 429 });
    if (pw === "bad") return NextResponse.json({ error: PASSWORD_WRONG }, { status: 401 });
    try {
      const { secret, uri } = await beginEnrolment(user.email);
      const qr = await QRCode.toDataURL(uri, { margin: 1, width: 240 });
      return NextResponse.json({ secret, qr });
    } catch (err) {
      return NextResponse.json(errorBody(err), { status: 400 });
    }
  }

  if (body.step === "confirm") {
    const key = `2fa:${user.email.toLowerCase()}`;
    const gate = await loginThrottle(key, { failClosed: true });
    if (!gate.allowed) return NextResponse.json({ error: "Too many incorrect codes. Try again later." }, { status: 429 });
    try {
      const { ok, backupCodes } = await confirmEnrolment(user.email, body.code ?? "");
      if (!ok) {
        await recordLoginFailure(key);
        return NextResponse.json({ error: "That code is not right. Check the app and try the next one." }, { status: 400 });
      }
      await clearLoginFailures(key);
      logActivity(user, "auth.2fa.enrolled", "turned on two-factor from Sign-in security");
      return NextResponse.json({ success: true, backupCodes });
    } catch (err) {
      return NextResponse.json(errorBody(err), { status: 500 });
    }
  }

  return NextResponse.json({ error: "Unknown step" }, { status: 400 });
});

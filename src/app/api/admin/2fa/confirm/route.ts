import { NextResponse } from "next/server";
import { createSession, liveSessionUser, verifyPendingTicket, SESSION_COOKIE, SESSION_COOKIE_OPTIONS } from "@/lib/auth";
import { logActivity } from "@/lib/team";
import { loginThrottle, recordLoginFailure, clearLoginFailures } from "@/lib/loginthrottle";
import { confirmEnrolment } from "@/lib/twofactor";
import { scoped } from "@/lib/routescope";

// Finishes enrolment: the first correct code proves the authenticator is
// actually working before the account is locked behind it. Returns the backup
// codes — the only time they are ever readable — and signs the person in.
export const POST = scoped(async (req: Request) => {
  let body: { ticket?: string; code?: string };
  try { body = await req.json(); } catch { return NextResponse.json({ error: "Invalid JSON" }, { status: 400 }); }

  const pending = await verifyPendingTicket(body.ticket);
  if (!pending || pending.stage !== "enrol") {
    return NextResponse.json({ error: "This sign-in attempt expired. Start again." }, { status: 401 });
  }

  const key = `2fa:${pending.email.toLowerCase()}`;
  const gate = await loginThrottle(key);
  if (!gate.allowed) {
    return NextResponse.json(
      { error: "Too many incorrect codes. Try again later." },
      { status: 429, headers: { "Retry-After": String(gate.retryAfterSec ?? 900) } },
    );
  }

  const { ok, backupCodes } = await confirmEnrolment(pending.email, body.code ?? "");
  if (!ok) {
    await recordLoginFailure(key);
    return NextResponse.json({ error: "That code is not right. Check the app and try the next one." }, { status: 401 });
  }
  await clearLoginFailures(key);

  const user = await liveSessionUser(pending.email, pending.name, pending.owner);
  if (!user) return NextResponse.json({ error: "This account is no longer active." }, { status: 403 });

  logActivity(user, "auth.2fa.enrolled", "set up two-factor authentication");
  const token = await createSession(user);
  const res = NextResponse.json({ success: true, backupCodes });
  res.cookies.set(SESSION_COOKIE, token, SESSION_COOKIE_OPTIONS);
  return res;
});

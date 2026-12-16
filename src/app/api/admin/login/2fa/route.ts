import { NextResponse } from "next/server";
import { createSession, liveSessionUser, verifyPendingTicket, SESSION_COOKIE, SESSION_COOKIE_OPTIONS } from "@/lib/auth";
import { logActivity } from "@/lib/team";
import { loginThrottle, recordLoginFailure, clearLoginFailures } from "@/lib/loginthrottle";
import { verifySecondFactor } from "@/lib/twofactor";
import { scoped } from "@/lib/routescope";
import { logFailedSignIn, clientIp } from "@/lib/signinaudit";

// Step two of login: a valid pending ticket plus a live authenticator code (or
// one backup code) exchanges for the real session cookie.
export const POST = scoped(async (req: Request) => {
  let body: { ticket?: string; code?: string };
  try { body = await req.json(); } catch { return NextResponse.json({ error: "Invalid JSON" }, { status: 400 }); }

  const pending = await verifyPendingTicket(body.ticket);
  if (!pending || pending.stage !== "verify") {
    return NextResponse.json({ error: "This sign-in attempt expired. Start again." }, { status: 401 });
  }

  // Keyed on the ACCOUNT, not on the client IP. loginKey() derives its key from
  // X-Forwarded-For, which the caller controls and can vary per request to keep
  // resetting their own bucket — tolerable when guessing a password, useless
  // against a six-digit code. The email comes from a signed ticket instead, so
  // there is nothing to spoof.
  const key = `2fa:${pending.email.toLowerCase()}`;
  const gate = await loginThrottle(key);
  if (!gate.allowed) {
    return NextResponse.json(
      { error: "Too many incorrect codes. Try again later." },
      { status: 429, headers: { "Retry-After": String(gate.retryAfterSec ?? 900) } },
    );
  }

  const result = await verifySecondFactor(pending.email, body.code ?? "");
  if (result === "bad") {
    await recordLoginFailure(key);
    // The password was right and the code was not: worth keeping a record of.
    await logFailedSignIn(pending.email, "The 2FA code", clientIp(req));
    return NextResponse.json({ error: "That code is not right." }, { status: 401 });
  }
  await clearLoginFailures(key);

  // Re-read role/active state: the ticket is up to five minutes old.
  const user = await liveSessionUser(pending.email, pending.name, pending.owner);
  if (!user) return NextResponse.json({ error: "This account is no longer active." }, { status: 403 });

  logActivity(user, "auth.login", result === "ok-backup" ? "signed in with a BACKUP CODE" : "signed in with 2FA");
  const token = await createSession(user);
  const res = NextResponse.json({ success: true, usedBackupCode: result === "ok-backup", user: { email: user.email, name: user.name, role: user.role } });
  res.cookies.set(SESSION_COOKIE, token, SESSION_COOKIE_OPTIONS);
  return res;
});

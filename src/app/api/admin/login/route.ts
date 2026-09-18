import { NextResponse } from "next/server";
import { checkCredentials, createSession, createPendingTicket, SESSION_COOKIE, SESSION_COOKIE_OPTIONS, type SessionUser } from "@/lib/auth";
import { verifyTeamLogin, logActivity } from "@/lib/team";
import { loginKey, loginThrottle, recordLoginFailure, clearLoginFailures } from "@/lib/loginthrottle";
import { twoFactorStatus } from "@/lib/twofactor";
import { COMPANY_TENANT_ID } from "@/lib/tenant";
import { scoped } from "@/lib/routescope";

export const POST = scoped(async (req: Request) => {
  let body: { user?: string; password?: string };
  try { body = await req.json(); } catch { return NextResponse.json({ error: "Invalid JSON" }, { status: 400 }); }
  const login = (body.user ?? "").trim();
  const password = body.password ?? "";

  // Brute-force throttle (per IP + username).
  const key = loginKey(req, login);
  const gate = await loginThrottle(key);
  if (!gate.allowed) {
    return NextResponse.json(
      { error: "Too many failed attempts. Try again later." },
      { status: 429, headers: { "Retry-After": String(gate.retryAfterSec ?? 900) } },
    );
  }

  // Owner account (env) first, then team members (wa_users).
  let user: SessionUser | null = null;
  if (checkCredentials(login, password)) {
    user = { email: login, name: "Owner", role: "admin", tokenVersion: Number(process.env.ADMIN_TOKEN_EPOCH ?? "0") || 0, tenantId: COMPANY_TENANT_ID };
  } else {
    const member = await verifyTeamLogin(login, password);
    if (member) user = { email: member.email, name: member.name || member.email, role: member.role, tokenVersion: member.tokenVersion, tenantId: member.tenantId };
  }
  if (!user) {
    await recordLoginFailure(key);
    return NextResponse.json({ error: "Invalid credentials" }, { status: 401 });
  }
  await clearLoginFailures(key);

  // The password is proven; the session is NOT issued yet. Everyone owes a
  // second factor — either a code from an authenticator they already have, or
  // enrolling one now. The only way past this is migration 0079 not being
  // applied, in which case 2FA cannot be stored at all and login behaves as it
  // did before rather than locking the whole team out.
  let status;
  try {
    status = await twoFactorStatus(user.email);
  } catch {
    // Unreadable 2FA storage must not become "no 2FA required" — see twofactor.ts.
    return NextResponse.json({ error: "Could not verify two-factor authentication. Try again shortly." }, { status: 503 });
  }
  if (status.available) {
    const stage = status.enrolled ? "verify" : "enrol";
    return NextResponse.json({ twoFactor: stage, ticket: await createPendingTicket(user, stage) });
  }

  logActivity(user, "auth.login", "signed in (no second factor — migration 0079 not applied)");
  const token = await createSession(user);
  const res = NextResponse.json({ success: true, user: { email: user.email, name: user.name, role: user.role } });
  res.cookies.set(SESSION_COOKIE, token, SESSION_COOKIE_OPTIONS);
  return res;
});

import { NextResponse } from "next/server";
import { checkCredentials, createSession, createPendingTicket, SESSION_COOKIE, SESSION_COOKIE_OPTIONS, type SessionUser } from "@/lib/auth";
import { isReviewExempt } from "@/lib/reviewaccess";
import { signInBlockedReason } from "@/lib/tenantdelete";
import { verifyTeamLogin, logActivity } from "@/lib/team";
import { loginKey, loginThrottle, recordLoginFailure, clearLoginFailures } from "@/lib/loginthrottle";
import { twoFactorStatus } from "@/lib/twofactor";
import { ownerTenantId } from "@/lib/tenant";
import { scoped } from "@/lib/routescope";
import { businessUnavailableReason } from "@/lib/tenantcontext";
import { isOwnerAddress } from "@/lib/owneremail";
import { errorBody } from "@/lib/plainerror";
import { logFailedSignIn, clientIp } from "@/lib/signinaudit";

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
    user = { email: login, name: "Owner", role: "admin", tokenVersion: Number(process.env.ADMIN_TOKEN_EPOCH ?? "0") || 0, tenantId: ownerTenantId(), owner: true };
  } else {
    const member = await verifyTeamLogin(login, password);
    // The owner's own member row (in the owner's business) signs in as the
    // owner (verifyTeamLogin refuses that address in any other workspace).
    if (member) user = { email: member.email, name: member.name || member.email, role: member.role, tokenVersion: member.tokenVersion, tenantId: member.tenantId, owner: isOwnerAddress(member.email) && member.tenantId === ownerTenantId() };
  }
  if (!user) {
    await recordLoginFailure(key);
    // Kept in the account's business log; the throttle row is gone in a day.
    await logFailedSignIn(login, "The password", clientIp(req));
    return NextResponse.json({ error: "Invalid credentials" }, { status: 401 });
  }
  await clearLoginFailures(key);

  // A deleted workspace must not merely stop sending — its team must not be
  // able to work in it. Checked after the password so this reveals nothing to
  // someone who does not already hold valid credentials.
  const blocked = await signInBlockedReason(user.tenantId);
  if (blocked) return NextResponse.json({ ...errorBody(blocked) }, { status: 403 });

  // With business separation switched off on this deployment, only the
  // company may sign in (tenantcontext.ts otherBusinessesAllowed). Also after
  // the password, for the same reason as above.
  const unavailable = businessUnavailableReason(user.tenantId);
  if (unavailable) return NextResponse.json({ ...errorBody(unavailable) }, { status: 403 });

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
  // The one named exception: the Meta App Review account (META_REVIEW_EMAIL).
  //
  // A reviewer cannot complete a TOTP enrolment — no paired authenticator, and
  // a resubmission may be a different person — so without this the submission
  // fails on access rather than on merit. The password was proven above; only
  // the SECOND factor is waived, for ONE address, named in the environment
  // where an admin cannot grant it to themselves.
  //
  // Logged at every use rather than only when switched on, so the trail shows
  // how often it was actually used and whether it is still being used after
  // review ended. Health carries a standing warning for as long as it is set.
  if (status.available && isReviewExempt(user.email)) {
    console.warn(`[auth] META REVIEW BYPASS — the review account signed in WITHOUT a second factor (META_REVIEW_EMAIL is set). Remove it when review is finished.`);
    logActivity(user, "auth.login", "signed in via the Meta review bypass (no second factor)");
    const token = await createSession(user);
    const res = NextResponse.json({ success: true, user: { email: user.email, name: user.name, role: user.role } });
    res.cookies.set(SESSION_COOKIE, token, SESSION_COOKIE_OPTIONS);
    return res;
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

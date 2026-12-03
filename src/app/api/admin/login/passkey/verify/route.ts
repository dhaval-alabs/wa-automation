import { NextResponse } from "next/server";
import { verifyAuthenticationResponse } from "@simplewebauthn/server";
import { cookies } from "next/headers";
import { createSession, liveSessionUser, SESSION_COOKIE, SESSION_COOKIE_OPTIONS } from "@/lib/auth";
import { logActivity } from "@/lib/team";
import { loginThrottle, recordLoginFailure, clearLoginFailures } from "@/lib/loginthrottle";
import { findByCredentialId, openChallenge, relyingParty, touchPasskey, PASSKEY_CHALLENGE_COOKIE } from "@/lib/passkeys";
import { scoped } from "@/lib/routescope";
import { signInBlockedReason } from "@/lib/tenantdelete";
import { businessUnavailableReason } from "@/lib/tenantcontext";
import { errorBody } from "@/lib/plainerror";

export const dynamic = "force-dynamic";

// A verified passkey signs you straight in: no password, no TOTP code.
//
// That is not a shortcut around the second factor, it is a stronger one. The
// credential is bound by the browser to this exact origin, so the phishing site
// that would happily collect a password and a live 6-digit code cannot get the
// authenticator to respond at all. And userVerification is required, so a
// biometric or device PIN was checked before it signed — possession plus
// inherence, in one step.
export const POST = scoped(async (req: Request) => {
  let body: { response?: { id?: string } };
  try { body = await req.json(); } catch { return NextResponse.json({ error: "Invalid JSON" }, { status: 400 }); }

  const credentialId = body.response?.id;
  if (!credentialId) return NextResponse.json({ error: "No passkey in that response" }, { status: 400 });

  const sealed = (await cookies()).get(PASSKEY_CHALLENGE_COOKIE)?.value;
  const opened = await openChallenge(sealed, "login");
  if (!opened) return NextResponse.json({ error: "That sign-in attempt expired. Try again." }, { status: 400 });

  const stored = await findByCredentialId(credentialId);
  // Deliberately the same wording as a failed verification below: an anonymous
  // caller should not be able to tell "no such passkey here" from "that did not
  // verify", or this endpoint becomes a way to test whether a credential id is
  // registered with us.
  if (!stored) return NextResponse.json({ error: "That passkey was not accepted." }, { status: 401 });

  const key = `passkey:${stored.email.toLowerCase()}`;
  const gate = await loginThrottle(key);
  if (!gate.allowed) {
    return NextResponse.json(
      { error: "Too many attempts. Try again later." },
      { status: 429, headers: { "Retry-After": String(gate.retryAfterSec ?? 900) } },
    );
  }

  const { rpID, origin } = relyingParty(req);
  let verification;
  try {
    verification = await verifyAuthenticationResponse({
      response: body.response as never,
      expectedChallenge: opened.challenge,
      expectedOrigin: origin,
      expectedRPID: rpID,
      requireUserVerification: true,
      credential: {
        id: stored.credentialId,
        publicKey: new Uint8Array(Buffer.from(stored.publicKey, "base64url")),
        counter: stored.counter,
        transports: stored.transports as never,
      },
    });
  } catch {
    await recordLoginFailure(key);
    return NextResponse.json({ error: "That passkey was not accepted." }, { status: 401 });
  }

  if (!verification.verified) {
    await recordLoginFailure(key);
    return NextResponse.json({ error: "That passkey was not accepted." }, { status: 401 });
  }
  await clearLoginFailures(key);

  // A passkey is registered from a signed-in session for that same address,
  // and only a proven owner session can carry the owner's — so a verified
  // passkey stored under it is the owner's (auth.ts, SessionUser.owner).
  const user = await liveSessionUser(stored.email, stored.email, true);
  if (!user) return NextResponse.json({ error: "This account is no longer active." }, { status: 403 });

  // The same two workspace gates the password sign-in applies
  // (login/route.ts). A passkey skipped both: a workspace scheduled for
  // deletion kept signing in with one, and so did another business while
  // business separation is switched off on this deployment. After the
  // verification, so neither reveals anything to someone without the key.
  const blocked = await signInBlockedReason(user.tenantId);
  if (blocked) return NextResponse.json({ ...errorBody(blocked) }, { status: 403 });
  const unavailable = businessUnavailableReason(user.tenantId);
  if (unavailable) return NextResponse.json({ ...errorBody(unavailable) }, { status: 403 });

  // Synced passkeys legitimately never advance their counter, so this is
  // recorded rather than policed — a stalled counter is normal, not a clone.
  await touchPasskey(stored.credentialId, verification.authenticationInfo.newCounter);

  logActivity(user, "auth.login", "signed in with a passkey");
  const token = await createSession(user);
  const res = NextResponse.json({ success: true, user: { email: user.email, name: user.name, role: user.role } });
  res.cookies.set(SESSION_COOKIE, token, SESSION_COOKIE_OPTIONS);
  res.cookies.set(PASSKEY_CHALLENGE_COOKIE, "", { ...SESSION_COOKIE_OPTIONS, maxAge: 0 });
  return res;
});

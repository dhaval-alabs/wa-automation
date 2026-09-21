// "View as tenant" — the owner seeing a customer's workspace for support.
//
// ── Why it is not a re-minted session ────────────────────────────────────────
//
// The obvious implementation is to re-sign the owner's session with a different
// tenant. It cannot work here: SessionUser.tenantId is deliberately NOT in the
// JWT (see auth.ts) — it is re-read from wa_users on every request so that
// moving somebody between businesses takes effect immediately rather than at
// token expiry. A tenant claim in the token would be ignored.
//
// So impersonation rides in a SECOND cookie beside the session, and
// currentUser() overlays it. That has a property worth having on purpose: the
// two are independent, so the impersonation cookie ALONE grants nothing. It is
// honoured only while the accompanying session belongs to the platform owner,
// and that is re-checked against the environment on every request rather than
// trusted from the cookie. Stealing it gets you nothing at all.
//
// ── Read-only, and why ───────────────────────────────────────────────────────
//
// A write made while impersonating lands in the customer's own data looking
// exactly like something their team did. Their audit trail cannot distinguish
// it, which means the platform operator can silently alter a customer's records
// and the customer has no way to see that it happened. That is not a risk to
// manage with a banner; it is a thing not to build. So writes are refused for
// the duration — see routescope.ts.
//
// Support work that genuinely needs a write is done from the owner console,
// where it is attributed to the owner in tenant_audit and the customer's own
// history stays honest.

import { SignJWT, jwtVerify } from "jose";
import { deriveKey, IMPERSONATION_KEY_INFO } from "./keys";

export const IMPERSONATION_COOKIE = "mb_impersonate";

// Long enough to look into a support question, short enough that nobody is
// still impersonating an hour later because they forgot. It is not a mode you
// should be able to live in.
const TTL_SECONDS = 30 * 60;

export interface Impersonation {
  tenantId: string;
  /** The owner who started it, so the session and the cookie can be compared. */
  actorEmail: string;
  startedAt: number;
}

function key(): Uint8Array {
  return new Uint8Array(deriveKey(IMPERSONATION_KEY_INFO));
}

export async function mintImpersonation(tenantId: string, actorEmail: string): Promise<string> {
  if (!tenantId) throw new Error("mintImpersonation requires a tenant id");
  if (!actorEmail) throw new Error("mintImpersonation requires an actor");
  const now = Math.floor(Date.now() / 1000);
  return new SignJWT({ tid: tenantId, act: actorEmail.toLowerCase() })
    .setProtectedHeader({ alg: "HS256" })
    .setIssuedAt(now)
    .setExpirationTime(now + TTL_SECONDS)
    .sign(key());
}

/**
 * Read the cookie. Returns null for anything wrong — expired, forged, or signed
 * with another subsystem's key.
 *
 * Note this does NOT decide whether the impersonation is allowed. That question
 * needs the session, and it is answered in auth.ts where the session is known.
 */
export async function readImpersonation(token: string | undefined): Promise<Impersonation | null> {
  if (!token) return null;
  try {
    const { payload } = await jwtVerify(token, key());
    const tid = typeof payload.tid === "string" ? payload.tid : "";
    const act = typeof payload.act === "string" ? payload.act : "";
    if (!tid || !act) return null;
    return { tenantId: tid, actorEmail: act, startedAt: (payload.iat ?? 0) * 1000 };
  } catch {
    return null;
  }
}

export const IMPERSONATION_COOKIE_OPTIONS = {
  httpOnly: true,
  sameSite: "lax" as const,
  secure: process.env.NODE_ENV === "production",
  path: "/",
  maxAge: TTL_SECONDS,
};

export { TTL_SECONDS as IMPERSONATION_TTL_SECONDS };

/**
 * Should this impersonation apply, and what does the session become?
 *
 * Pure, and separate from currentUser(), because this is the security decision
 * and it has to be testable without standing up cookies, JWT verification and
 * a revocation lookup. It was not, and a mutation removing the owner check
 * below left the entire impersonation test file green.
 *
 * Three conditions, all of which must hold:
 *
 *   1. there is a valid cookie
 *   2. the SESSION belongs to the platform owner — decided by the caller from
 *      the environment, never from the cookie. This is what makes a stolen
 *      cookie worthless rather than merely short-lived.
 *   3. the cookie names the same person as the session, so one owner's cookie
 *      cannot be replayed under another account
 */
export function applyImpersonation<T extends { email: string; tenantId: string }>(
  user: T,
  imp: Impersonation | null,
  sessionIsOwner: boolean,
): T & { impersonating?: { ofTenantId: string; ownTenantId: string; startedAt: number } } {
  if (!imp) return user;
  if (!sessionIsOwner) return user;
  if (imp.actorEmail !== user.email.toLowerCase()) return user;
  // Impersonating your own tenant is a no-op, not an error.
  if (imp.tenantId === user.tenantId) return user;
  return {
    ...user,
    tenantId: imp.tenantId,
    impersonating: { ofTenantId: imp.tenantId, ownTenantId: user.tenantId, startedAt: imp.startedAt },
  };
}

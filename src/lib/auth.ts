import { SignJWT, jwtVerify } from "jose";
import { cookies } from "next/headers";
import { readImpersonation, applyImpersonation, IMPERSONATION_COOKIE } from "./impersonation";
import { cache } from "react";
import { timingSafeEqual } from "crypto";
import { verifyPassword, getMemberAuthState, memberTenantId } from "./team";
import { deriveKey, TICKET_KEY_INFO } from "./keys";
import { COMPANY_TENANT_ID } from "./tenant";
import { isOwnerAddress } from "./owneremail";
// Type-only, so this does NOT create a runtime import cycle with teams.ts
// (which imports SessionUser from here, also type-only).
import type { Team, Role } from "./teams";

const COOKIE = "wa_admin_session";

// Constant-time string compare (avoids login timing oracles).
function strEq(a: string, b: string): boolean {
  const ba = Buffer.from(a), bb = Buffer.from(b);
  if (ba.length !== bb.length) return false;
  return timingSafeEqual(ba, bb);
}

// The owner is the env ADMIN_USER account (no wa_users row).
//
// The env side is TRIMMED, the session side is not, and the asymmetry is
// deliberate. ADMIN_USER is hand-entered configuration — pasted into a Vercel
// field or a .env file — where a trailing space or newline is an operator typo
// that silently denies the owner their own account, with nothing in any UI to
// show why. The session email is machine-generated from the login form or a
// wa_users row, so whitespace there is not a typo but something odd, and
// strictness is the right answer.
function isOwnerEmail(email: string): boolean {
  const u = process.env.ADMIN_USER?.trim();
  return !!u && email.toLowerCase() === u.toLowerCase();
}

// Owner sessions carry this epoch; bump ADMIN_TOKEN_EPOCH in the environment to
// force the owner to re-authenticate everywhere (e.g. after a secret rotation).
function ownerEpoch(): number {
  return Number(process.env.ADMIN_TOKEN_EPOCH ?? "0") || 0;
}

export interface SessionUser {
  email: string;
  name: string;
  role: Role;
  tokenVersion?: number;   // revocation epoch embedded in the JWT
  // Proven to be the platform owner: set ONLY where checkCredentials passed
  // (or an owner passkey was used), and carried in the JWT as `own`. Owner
  // identity used to be "the email equals ADMIN_USER", and a team member row
  // can hold any email — a customer admin could add a member under the owner's
  // address, reset its 2FA, sign in as it and be handed the owner console.
  owner?: boolean;
  // Which team's numbers this person works (0073). Deliberately NOT in the JWT:
  // it is re-read from wa_users on every request alongside role, so moving
  // somebody between teams takes effect at once instead of at token expiry.
  // null = unrestricted (the owner, admins, and members not yet assigned).
  team?: Team | null;
  // Which business this person belongs to (0083). Not in the JWT either, and
  // for the same reason `team` is not — it is re-read from wa_users on every
  // request, which getMemberAuthState was already doing, so it costs nothing
  // and can never be stale.
  //
  // Keeping it out of the token also means the seven-day sessions already in
  // people's browsers stay valid. A tenant claim would have made every one of
  // them unverifiable, which is a portal-wide logout dressed up as a schema
  // change.
  tenantId: string;
  // Set only while the platform owner is viewing a customer's workspace. The
  // presence of this field is what every "you are impersonating" affordance
  // keys off, and what makes the session read-only (see routescope.ts).
  //
  // `tenantId` above is ALREADY the impersonated tenant when this is set — the
  // overlay happens in currentUser() so that scoped() and every db() call
  // downstream need no knowledge of impersonation at all. This field records
  // where the owner actually belongs, so they can be sent back.
  impersonating?: { ofTenantId: string; ownTenantId: string; startedAt: number };
}

function secret(): Uint8Array {
  const s = process.env.ADMIN_JWT_SECRET;
  // HS256 needs a ≥256-bit (32-byte) key to meet its security assumptions.
  if (!s || s.length < 32) throw new Error("ADMIN_JWT_SECRET missing or too short (need ≥32 chars)");
  return new TextEncoder().encode(s);
}

export async function createSession(user: SessionUser): Promise<string> {
  return new SignJWT({ sub: user.email, n: user.name, r: user.role, v: user.tokenVersion ?? 0, ...(user.owner ? { own: 1 } : {}) })
    .setProtectedHeader({ alg: "HS256" })
    .setIssuedAt()
    .setExpirationTime("7d")
    .sign(secret());
}

export async function verifySession(token: string | undefined): Promise<SessionUser | null> {
  if (!token) return null;
  try {
    const { payload } = await jwtVerify(token, secret());
    if (typeof payload.sub !== "string") return null;
    const email = payload.sub;
    const ver = typeof payload.v === "number" ? payload.v : 0;

    // Owner session (env account): validated against the owner epoch so the
    // owner can be force-logged-out by bumping ADMIN_TOKEN_EPOCH.
    if (isOwnerEmail(email)) {
      if (ver !== ownerEpoch()) return null;
      // The owner's address alone proves nothing (see SessionUser.owner). A
      // token for it without the claim is refused outright — it is not
      // treated as a member either, because no member may hold that address.
      if (payload.own !== 1) return null;
      // The owner is an env account with no wa_users row, so there is nothing to
      // read a tenant from. They are the company's own operator by definition.
      return { email, name: typeof payload.n === "string" ? payload.n : "", role: "admin", tokenVersion: ver, team: null, tenantId: COMPANY_TENANT_ID, owner: true };
    }

    // Team member: re-read live auth state so deactivation and role changes
    // take effect immediately, and a token_version bump revokes old sessions.
    const state = await getMemberAuthState(email);
    if (!state) return null;                       // deleted / deactivated → reject
    if (state.tokenVersion !== ver) return null;   // revoked (e.g. password changed)
    return { email, name: typeof payload.n === "string" ? payload.n : "", role: state.role, tokenVersion: ver, team: state.team ?? null, tenantId: state.tenantId };
  } catch {
    return null;
  }
}

// Validate the OWNER credentials against env (team members live in wa_users).
// Prefers ADMIN_PASSWORD_HASH (scrypt "salt:hash", set via hashPassword) so the
// plaintext password never lives in the environment; falls back to a constant-
// time compare of the legacy ADMIN_PASSWORD. Both username and password are
// compared in constant time to avoid timing oracles.
export function checkCredentials(user: string, password: string): boolean {
  const u = process.env.ADMIN_USER;
  if (!u) return false;
  const userOk = strEq(user, u);
  const hash = process.env.ADMIN_PASSWORD_HASH;
  const plain = process.env.ADMIN_PASSWORD;
  let passOk = false;
  if (hash) passOk = verifyPassword(password, hash);
  else if (plain) passOk = strEq(password, plain);
  return userOk && passOk;
}

// Wrapped in React cache() so the per-request revocation DB lookup in
// verifySession runs at most once per request even when several helpers
// (requireAdmin, requireRoleAdmin…) all call currentUser.
export const currentUser = cache(async (): Promise<SessionUser | null> => {
  const jar = await cookies();
  const user = await verifySession(jar.get(COOKIE)?.value);
  if (!user) return null;

  // ── Impersonation overlay ──────────────────────────────────────────────────
  //
  // Applied here, at the single place the rest of the application asks "who is
  // this and which business are they in?", so that scoped(), withTenantIfEnabled
  // and all 202 handlers get the impersonated tenant without one of them being
  // edited or needing to know this exists.
  //
  // Three independent conditions, all re-checked per request:
  //
  //   1. a cookie that verifies under the impersonation key — which no other
  //      subsystem holds, so a session or 2FA ticket cannot be replayed here
  //   2. the live session is the PLATFORM OWNER, read from the environment and
  //      not from the cookie. This is what makes the impersonation cookie
  //      worthless on its own: stolen and replayed by anybody else it does
  //      nothing at all.
  //   3. the cookie names the same person as the session, so one owner's
  //      cookie cannot be used under another account
  const imp = await readImpersonation(jar.get(IMPERSONATION_COOKIE)?.value);
  return applyImpersonation(user, imp, isOwnerEmail(user.email));
});

// ── Half-authenticated tickets (password proven, second factor still owed) ────
//
// Signed with a key DERIVED from ADMIN_JWT_SECRET rather than the secret
// itself, so a ticket is not merely rejected as a session cookie — it cannot
// verify as one at all. The two subsystems hold different keys.
//
// Five minutes is enough to read a code off a phone or scan a QR, and short
// enough that a ticket left in a browser history or a proxy log is dead by the
// time anyone finds it.
const TICKET_TTL = "5m";
export type PendingStage = "verify" | "enrol";
// A ticket deliberately carries NO tenant. It is half-authenticated — the
// password is proven, the second factor is not — and it is rebuilt from the JWT
// rather than from the database, so any tenant on it would be a five-minute-old
// claim that nothing re-checked. Whoever redeems the ticket calls
// liveSessionUser, which reads the tenant fresh along with the role.
export interface PendingTicket extends Omit<SessionUser, "tenantId"> { stage: PendingStage; owner: boolean }

function ticketSecret(): Uint8Array {
  return new Uint8Array(deriveKey(TICKET_KEY_INFO));
}

export async function createPendingTicket(user: SessionUser, stage: PendingStage): Promise<string> {
  return new SignJWT({ sub: user.email, n: user.name, r: user.role, v: user.tokenVersion ?? 0, st: stage, ...(user.owner ? { own: 1 } : {}) })
    .setProtectedHeader({ alg: "HS256" })
    .setIssuedAt()
    .setExpirationTime(TICKET_TTL)
    .sign(ticketSecret());
}

export async function verifyPendingTicket(token: string | undefined): Promise<PendingTicket | null> {
  if (!token) return null;
  try {
    const { payload } = await jwtVerify(token, ticketSecret());
    if (typeof payload.sub !== "string") return null;
    const stage = payload.st;
    if (stage !== "verify" && stage !== "enrol") return null;
    return {
      email: payload.sub,
      name: typeof payload.n === "string" ? payload.n : "",
      role: payload.r === "admin" || payload.r === "lead" ? payload.r : "member",
      tokenVersion: typeof payload.v === "number" ? payload.v : 0,
      stage,
      owner: payload.own === 1,
    };
  } catch {
    return null;
  }
}

export async function requireAdmin(): Promise<boolean> {
  return (await currentUser()) !== null;
}

// True only for admins (the owner account or members with the admin role).
export async function requireRoleAdmin(): Promise<boolean> {
  return (await currentUser())?.role === "admin";
}

/**
 * True ONLY for the platform owner — the env ADMIN_USER account that runs
 * Mindbird itself. This is not the same question as requireRoleAdmin().
 *
 * requireRoleAdmin() is true for anybody holding the admin ROLE, which today
 * means an Analytix Labs admin and, once Mindbird has customers, means every
 * customer's own admin too. Those people administer THEIR business. They must
 * never see the platform's cross-tenant view, another tenant's numbers, or
 * platform internals like cron liveness.
 *
 * Deliberately email-based rather than a role or a column: the set of people
 * who run the platform is exactly one account, it lives in the environment
 * rather than in tenant-writable data, and no tenant admin can grant it to
 * themselves by editing a row they already control.
 */
export async function isPlatformOwner(): Promise<boolean> {
  const u = await currentUser();
  return !!u && isOwnerEmail(u.email);
}

/**
 * May the signed-in admin reset this account's second factor or recovery number?
 *
 * Those resets take an account back down to a password, and they used to
 * accept any address: an admin of ANY workspace could clear anybody's 2FA,
 * including the platform owner's, because the tables they touch are platform
 * tables read through serviceDb() with no tenant on them. Now: the owner may
 * reset anyone; an admin only a member of their own workspace; and the owner's
 * address — which has no member row — only the owner.
 */
export async function mayManageAccount(email: string): Promise<boolean> {
  if (await isPlatformOwner()) return true;
  // The owner's own account — whatever workspace its member row sits in.
  if (isOwnerAddress(email)) return false;
  const caller = await currentUser();
  if (!caller || caller.role !== "admin") return false;
  const target = await memberTenantId(email);
  return target !== null && target === caller.tenantId;
}

/**
 * Rebuild a session user from LIVE state, for the moment a pending ticket is
 * redeemed. The ticket carries a role, but it was minted up to five minutes
 * earlier — long enough for someone to have been demoted, deactivated or had
 * their sessions revoked while they were reaching for their phone. Trusting the
 * claim would let that window hand out a session that should no longer exist.
 */
export async function liveSessionUser(email: string, name: string, provenOwner = false): Promise<SessionUser | null> {
  if (isOwnerEmail(email)) {
    // Only a ticket minted after checkCredentials (or an owner passkey) may
    // become the owner. Anything else carrying the address is refused.
    if (!provenOwner) return null;
    return { email, name: name || "Owner", role: "admin", tokenVersion: ownerEpoch(), team: null, tenantId: COMPANY_TENANT_ID, owner: true };
  }
  const state = await getMemberAuthState(email);
  if (!state) return null;
  return { email, name, role: state.role, tokenVersion: state.tokenVersion, team: state.team ?? null, tenantId: state.tenantId };
}

// Single definition of how the session cookie is set, so the login route and
// both 2FA routes cannot drift apart on httpOnly/secure/sameSite.
export const SESSION_COOKIE_OPTIONS = {
  httpOnly: true,
  secure: true,
  sameSite: "lax",
  path: "/",
  maxAge: 60 * 60 * 24 * 7,
} as const;

export const SESSION_COOKIE = COOKIE;

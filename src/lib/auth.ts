import { SignJWT, jwtVerify } from "jose";
import { cookies } from "next/headers";
import { cache } from "react";
import { timingSafeEqual } from "crypto";
import { verifyPassword, getMemberAuthState } from "./team";
// Type-only, so this does NOT create a runtime import cycle with teams.ts
// (which imports SessionUser from here, also type-only).
import type { Team } from "./teams";

const COOKIE = "wa_admin_session";

// Constant-time string compare (avoids login timing oracles).
function strEq(a: string, b: string): boolean {
  const ba = Buffer.from(a), bb = Buffer.from(b);
  if (ba.length !== bb.length) return false;
  return timingSafeEqual(ba, bb);
}

// The owner is the env ADMIN_USER account (no wa_users row).
function isOwnerEmail(email: string): boolean {
  const u = process.env.ADMIN_USER;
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
  role: "admin" | "member";
  tokenVersion?: number;   // revocation epoch embedded in the JWT
  // Which team's numbers this person works (0073). Deliberately NOT in the JWT:
  // it is re-read from wa_users on every request alongside role, so moving
  // somebody between teams takes effect at once instead of at token expiry.
  // null = unrestricted (the owner, admins, and members not yet assigned).
  team?: Team | null;
}

function secret(): Uint8Array {
  const s = process.env.ADMIN_JWT_SECRET;
  // HS256 needs a ≥256-bit (32-byte) key to meet its security assumptions.
  if (!s || s.length < 32) throw new Error("ADMIN_JWT_SECRET missing or too short (need ≥32 chars)");
  return new TextEncoder().encode(s);
}

export async function createSession(user: SessionUser): Promise<string> {
  return new SignJWT({ sub: user.email, n: user.name, r: user.role, v: user.tokenVersion ?? 0 })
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
      return { email, name: typeof payload.n === "string" ? payload.n : "", role: "admin", tokenVersion: ver, team: null };
    }

    // Team member: re-read live auth state so deactivation and role changes
    // take effect immediately, and a token_version bump revokes old sessions.
    const state = await getMemberAuthState(email);
    if (!state) return null;                       // deleted / deactivated → reject
    if (state.tokenVersion !== ver) return null;   // revoked (e.g. password changed)
    return { email, name: typeof payload.n === "string" ? payload.n : "", role: state.role, tokenVersion: ver, team: state.team ?? null };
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
  const token = (await cookies()).get(COOKIE)?.value;
  return verifySession(token);
});

export async function requireAdmin(): Promise<boolean> {
  return (await currentUser()) !== null;
}

// True only for admins (the owner account or members with the admin role).
export async function requireRoleAdmin(): Promise<boolean> {
  return (await currentUser())?.role === "admin";
}

export const SESSION_COOKIE = COOKIE;

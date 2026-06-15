import { SignJWT, jwtVerify } from "jose";
import { cookies } from "next/headers";
import { timingSafeEqual } from "crypto";
import { verifyPassword } from "./team";

const COOKIE = "wa_admin_session";

// Constant-time string compare (avoids login timing oracles).
function strEq(a: string, b: string): boolean {
  const ba = Buffer.from(a), bb = Buffer.from(b);
  if (ba.length !== bb.length) return false;
  return timingSafeEqual(ba, bb);
}

export interface SessionUser {
  email: string;
  name: string;
  role: "admin" | "member";
}

function secret(): Uint8Array {
  const s = process.env.ADMIN_JWT_SECRET;
  // HS256 needs a ≥256-bit (32-byte) key to meet its security assumptions.
  if (!s || s.length < 32) throw new Error("ADMIN_JWT_SECRET missing or too short (need ≥32 chars)");
  return new TextEncoder().encode(s);
}

export async function createSession(user: SessionUser): Promise<string> {
  return new SignJWT({ sub: user.email, n: user.name, r: user.role })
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
    return {
      email: payload.sub,
      name: typeof payload.n === "string" ? payload.n : "",
      // Sessions minted before roles existed are owner sessions → admin.
      role: payload.r === "member" ? "member" : "admin",
    };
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

export async function currentUser(): Promise<SessionUser | null> {
  const token = (await cookies()).get(COOKIE)?.value;
  return verifySession(token);
}

export async function requireAdmin(): Promise<boolean> {
  return (await currentUser()) !== null;
}

// True only for admins (the owner account or members with the admin role).
export async function requireRoleAdmin(): Promise<boolean> {
  return (await currentUser())?.role === "admin";
}

export const SESSION_COOKIE = COOKIE;

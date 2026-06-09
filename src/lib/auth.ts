import { SignJWT, jwtVerify } from "jose";
import { cookies } from "next/headers";

const COOKIE = "wa_admin_session";

function secret(): Uint8Array {
  const s = process.env.ADMIN_JWT_SECRET;
  if (!s || s.length < 16) throw new Error("ADMIN_JWT_SECRET missing or too short");
  return new TextEncoder().encode(s);
}

export async function createSession(user: string): Promise<string> {
  return new SignJWT({ sub: user })
    .setProtectedHeader({ alg: "HS256" })
    .setIssuedAt()
    .setExpirationTime("7d")
    .sign(secret());
}

export async function verifySession(token: string | undefined): Promise<{ sub: string } | null> {
  if (!token) return null;
  try {
    const { payload } = await jwtVerify(token, secret());
    return typeof payload.sub === "string" ? { sub: payload.sub } : null;
  } catch {
    return null;
  }
}

// Validate admin credentials against env.
export function checkCredentials(user: string, password: string): boolean {
  const u = process.env.ADMIN_USER, p = process.env.ADMIN_PASSWORD;
  return !!u && !!p && user === u && password === p;
}

export async function requireAdmin(): Promise<boolean> {
  const token = (await cookies()).get(COOKIE)?.value;
  return (await verifySession(token)) !== null;
}

export const SESSION_COOKIE = COOKIE;

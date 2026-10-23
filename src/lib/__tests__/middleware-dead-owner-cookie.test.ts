// An owner cookie the server no longer accepts must not trap anyone.
//
// After owner sessions started requiring a proof claim, the owner's existing
// cookie was refused by the server but still looked valid to middleware (it
// only checked the signature). Every panel said "session expired", Log out
// could not clear it, and /login bounced straight back to the dashboard.
// Middleware now applies the same owner rule and drops a dead cookie.
import { describe, it, expect, beforeEach, vi } from "vitest";
import { NextRequest } from "next/server";
import { SignJWT } from "jose";

vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined }) }));

const SECRET = "s".repeat(40);
const OWNER = "owner@alabs.local";
const sign = (claims: Record<string, unknown>) =>
  new SignJWT(claims).setProtectedHeader({ alg: "HS256" }).setIssuedAt().setExpirationTime("7d").sign(new TextEncoder().encode(SECRET));

const { middleware } = await import("../../middleware");
const hit = (path: string, token: string) =>
  middleware(new NextRequest(`https://portal.test${path}`, { headers: { cookie: `wa_admin_session=${token}`, host: "portal.test" } }));
const cleared = (res: Response) => /wa_admin_session=;.*Max-Age=0/i.test(res.headers.get("set-cookie") ?? "");

beforeEach(() => {
  process.env.ADMIN_JWT_SECRET = SECRET;
  process.env.ADMIN_USER = OWNER;
  delete process.env.ADMIN_TOKEN_EPOCH;
});

describe("an owner cookie from before the owner proof", () => {
  it("lets /login render instead of bouncing back to the dashboard, and clears the cookie", async () => {
    const res = await hit("/login", await sign({ sub: OWNER, v: 0 }));
    expect(res.headers.get("location")).toBeNull();
    expect(cleared(res)).toBe(true);
  });

  it("sends the dashboard to sign-in, clearing the cookie", async () => {
    const res = await hit("/admin", await sign({ sub: OWNER, v: 0 }));
    expect(new URL(res.headers.get("location")!).pathname).toBe("/login");
    expect(cleared(res)).toBe(true);
  });

  it("answers its API calls 401 and clears the cookie, so the page can recover", async () => {
    const res = await hit("/api/admin/me", await sign({ sub: OWNER, v: 0 }));
    expect(res.status).toBe(401);
    expect(cleared(res)).toBe(true);
  });
});

describe("live sessions are untouched", () => {
  it("a proven owner cookie still goes straight to the dashboard", async () => {
    const res = await hit("/login", await sign({ sub: OWNER, v: 0, own: 1 }));
    expect(new URL(res.headers.get("location")!).pathname).toBe("/admin");
    expect(cleared(res)).toBe(false);
  });

  it("a team member's cookie is unchanged (no owner claim needed)", async () => {
    const res = await hit("/admin", await sign({ sub: "member@customer.com", v: 3 }));
    expect(res.headers.get("location")).toBeNull();
    expect(cleared(res)).toBe(false);
  });

  it("a bumped owner epoch signs the owner out everywhere, as intended", async () => {
    process.env.ADMIN_TOKEN_EPOCH = "2";
    const res = await hit("/admin", await sign({ sub: OWNER, v: 0, own: 1 }));
    expect(new URL(res.headers.get("location")!).pathname).toBe("/login");
  });
});

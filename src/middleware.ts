import { NextResponse, type NextRequest } from "next/server";
import { jwtVerify } from "jose";
import { SESSIONLESS_AUTH_PATHS } from "./lib/sessionless";

const COOKIE = "wa_admin_session";

// Signed and unexpired — plus the one rule about WHO that needs no database:
// a cookie for the owner's address must carry the owner proof and the current
// owner epoch, exactly as verifySession requires (auth.ts). Without this, an
// owner cookie the server had stopped accepting still looked valid here, so
// every panel said "session expired" and /login bounced straight back to the
// dashboard — nobody could sign out or back in. Live state (deactivated,
// revoked) is still the server's job; the dashboard clears those itself.
async function valid(token: string | undefined): Promise<boolean> {
  if (!token) return false;
  try {
    const { payload } = await jwtVerify(token, new TextEncoder().encode(process.env.ADMIN_JWT_SECRET ?? ""));
    const owner = process.env.ADMIN_USER?.trim().toLowerCase();
    if (owner && typeof payload.sub === "string" && payload.sub.toLowerCase() === owner) {
      const epoch = Number(process.env.ADMIN_TOKEN_EPOCH ?? "0") || 0;
      const ver = typeof payload.v === "number" ? payload.v : 0;
      if (payload.own !== 1 || ver !== epoch) return false;
    }
    return true;
  } catch {
    return false;
  }
}

// A cookie that is present but no longer a session is removed on the way
// past, so the browser stops presenting it and sign-in starts clean.
function dropDeadCookie(res: NextResponse, token: string | undefined, ok: boolean): NextResponse {
  if (token && !ok) res.cookies.set(COOKIE, "", { httpOnly: true, secure: true, sameSite: "lax", path: "/", maxAge: 0 });
  return res;
}

// CSRF defense for cookie-authenticated, state-changing requests. Browsers
// always attach an Origin header on cross-origin (and same-origin non-GET)
// requests, so an Origin whose host differs from the request host is a forged
// cross-site request. Token-authenticated routes (webhooks, public API) don't
// use cookies and aren't reachable here.
function csrfBlocked(req: NextRequest): boolean {
  const m = req.method;
  if (m === "GET" || m === "HEAD" || m === "OPTIONS") return false;
  const origin = req.headers.get("origin");
  if (!origin) return false;   // non-browser client (no ambient cookie CSRF vector)
  try {
    return new URL(origin).host !== (req.headers.get("host") ?? req.nextUrl.host);
  } catch {
    return true;
  }
}

// Stops the browser caching authenticated pages (and the login page) in its
// disk / back-forward cache. Without this, the Back button can resurface the
// cached dashboard after sign-out, or show the cached sign-in form even though
// the user is already authenticated.
function noStore(res: NextResponse): NextResponse {
  res.headers.set("Cache-Control", "no-store, no-cache, must-revalidate, max-age=0");
  res.headers.set("Pragma", "no-cache");
  res.headers.set("Expires", "0");
  return res;
}

// The sign-in steps that cannot require a session — see sessionless.ts.


export async function middleware(req: NextRequest) {
  const { pathname } = req.nextUrl;
  const token = req.cookies.get(COOKIE)?.value;
  const ok = await valid(token);

  const isAdminApi = pathname.startsWith("/api/admin") && !SESSIONLESS_AUTH_PATHS.has(pathname);
  const isOwnerApi = pathname.startsWith("/api/owner");

  // Cookie-authenticated APIs → CSRF check, then auth gate (401 JSON).
  if (isAdminApi || isOwnerApi) {
    if (csrfBlocked(req)) return NextResponse.json({ error: "Cross-site request blocked" }, { status: 403 });
    if (!ok) return dropDeadCookie(NextResponse.json({ error: "Unauthorized" }, { status: 401 }), token, ok);
    return NextResponse.next();
  }

  // Sign-in page: already authenticated → bounce to the dashboard (handles the
  // Back button landing on a cached login form). Always no-store so Back forces
  // a revalidation through this check instead of replaying a cached page.
  if (pathname === "/login") {
    if (ok) {
      const url = req.nextUrl.clone();
      url.pathname = "/admin";
      return noStore(NextResponse.redirect(url));
    }
    return dropDeadCookie(noStore(NextResponse.next()), token, ok);
  }

  // Admin pages → must be authenticated, and must never be cached so Back/Forward
  // can't resurface the dashboard after the session ends.
  if (pathname.startsWith("/admin")) {
    if (!ok) {
      const url = req.nextUrl.clone();
      url.pathname = "/login";
      return dropDeadCookie(noStore(NextResponse.redirect(url)), token, ok);
    }
    return noStore(NextResponse.next());
  }
  return NextResponse.next();
}

export const config = { matcher: ["/admin/:path*", "/login", "/api/admin/:path*", "/api/owner/:path*"] };

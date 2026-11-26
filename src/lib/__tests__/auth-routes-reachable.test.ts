import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync } from "fs";
import { join } from "path";

// This test exists because of a real lockout, caught minutes after it was
// pushed: middleware.ts exempted only the exact path "/api/admin/login" from
// its session gate, so every step-TWO route of the login flow — the 2FA code
// check, the enrolment pair, both passkey endpoints — was answered with 401 by
// the middleware before its handler ever ran. Since the 2FA table exists, every
// login returned "enrol", the enrolment call 401'd, and nobody could sign in at
// all. Existing cookies kept working, so it would not have shown up until the
// next person tried to log in.
//
// The failure is structural: these routes are the ones that CREATE a session,
// so they can never require one. A unit test of any single route would have
// passed — the bug lived in the gate in front of them. So this asserts the two
// lists agree, and it fails when someone adds a sign-in step and forgets the
// gate, which is exactly how it happened the first time.

const ROOT = join(__dirname, "../../..");
// The list lives in sessionless.ts, shared by middleware and scoped(); the
// middleware must still be the one importing it.
const middleware = readFileSync(join(ROOT, "src/middleware.ts"), "utf8");
const sessionless = readFileSync(join(ROOT, "src/lib/sessionless.ts"), "utf8");

function exemptPaths(): Set<string> {
  expect(middleware).toMatch(/import \{ SESSIONLESS_AUTH_PATHS \} from "\.\/lib\/sessionless"/);
  const block = sessionless.match(/SESSIONLESS_AUTH_PATHS = new Set\(\[([\s\S]*?)\]\)/);
  if (!block) throw new Error("SESSIONLESS_AUTH_PATHS not found in sessionless.ts");
  return new Set([...block[1].matchAll(/"([^"]+)"/g)].map(m => m[1]));
}

// Every route the signed-out login page can call, as the client actually calls
// them. Kept as literals rather than scraped, so a typo in the middleware list
// cannot be matched by the same typo here.
const SIGN_IN_STEPS = [
  "/api/admin/login",
  "/api/admin/login/2fa",
  "/api/admin/login/passkey/options",
  "/api/admin/login/passkey/verify",
  "/api/admin/2fa/setup",
  "/api/admin/2fa/confirm",
  "/api/admin/login/forgot",
  "/api/admin/login/forgot/verify",
  "/api/admin/login/forgot/link",
];

describe("the login flow is reachable without a session", () => {
  const exempt = exemptPaths();

  for (const path of SIGN_IN_STEPS) {
    it(`${path} is not behind the session gate`, () => {
      expect(exempt.has(path)).toBe(true);
    });
  }

  it("every exempt path is a route that actually exists", () => {
    for (const path of exempt) {
      const file = join(ROOT, "src/app", path, "route.ts");
      expect(readdirSync(join(file, "..")).includes("route.ts"), `${path} has no route.ts`).toBe(true);
    }
  });

  // The blast radius of getting this list wrong in the other direction.
  it("does NOT exempt the admin-only 2FA coverage and reset endpoint", () => {
    expect(exempt.has("/api/admin/2fa")).toBe(false);
  });

  it("decides by exact-path membership, so no prefix opens a sibling route", () => {
    // The whole guard, as one line: a prefix test here (startsWith on the
    // exempt list) would quietly make /api/admin/2fa public too.
    const guard = middleware.match(/const isAdminApi = .*/)?.[0] ?? "";
    expect(guard).toBe('const isAdminApi = pathname.startsWith("/api/admin") && !SESSIONLESS_AUTH_PATHS.has(pathname);');
  });
});

// The client is what decides which endpoints the login page hits. If someone
// adds a step there, this catches the half of the change that is easy to miss.
describe("the login page calls nothing the gate has not been told about", () => {
  it("every /api/ path in login/page.tsx is reachable signed out", () => {
    const page = readFileSync(join(ROOT, "src/app/login/page.tsx"), "utf8");
    const called = [...page.matchAll(/"(\/api\/[^"]+)"/g)].map(m => m[1]);
    expect(called.length).toBeGreaterThan(0);
    const exempt = exemptPaths();

    // Two ways to be reachable, and conflating them is how a non-admin path
    // ends up in the admin exemption list where it reads as a hole in the gate.
    //
    //   • an /api/admin path that is named in SESSIONLESS_AUTH_PATHS
    //   • a path the middleware never matches at all — the matcher covers only
    //     /api/admin and /api/owner, so /api/signup is public by construction
    //     and does not belong in a list of admin exemptions
    for (const path of called) {
      const gated = path.startsWith("/api/admin") || path.startsWith("/api/owner");
      const reachable = gated ? exempt.has(path) : true;
      expect(reachable, `login page calls ${path}, which needs a session`).toBe(true);
    }
  });

  it("the middleware matcher still covers only the two gated prefixes", () => {
    // The test above leans on that fact. If the matcher widened, a path the
    // login page calls could become gated without this file noticing.
    const matcher = middleware.match(/export const config = \{ matcher: \[(.*?)\] \}/)?.[1] ?? "";
    expect(matcher).toBe('"/admin/:path*", "/login", "/api/admin/:path*", "/api/owner/:path*"');
  });
});

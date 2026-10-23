// The boundary between running a business ON Mindbird and running Mindbird.
//
// requireRoleAdmin() answers "does this person hold the admin role". Today that
// means an Analytix Labs admin. Once Mindbird has customers it also means every
// customer's own admin — people who administer THEIR business and must never
// see another tenant's numbers or the platform's internals.
//
// So the owner check cannot be a role, and cannot be a column: a tenant admin
// already edits wa_users rows, and anything stored there is something they
// could eventually grant themselves. It is the env ADMIN_USER account, nothing
// else.
//
// These tests drive the REAL session path — a genuine signed cookie through
// currentUser — rather than stubbing currentUser out. The first version of this
// file spied on the exported currentUser, which isPlatformOwner never consults
// (it calls the module-local binding), so the stub did nothing: every "refuses"
// test passed because the session was always null, and only the positive
// controls revealed it. A gate test that cannot tell refusal from a broken
// fixture is worse than no gate test.
import { describe, it, expect, vi, beforeEach } from "vitest";

const OWNER = "priyesh@scaletrix.ai";
const h = vi.hoisted(() => ({
  token: undefined as string | undefined,
  member: null as null | { role: string; tokenVersion: number; team: null; tenantId: string },
}));

vi.mock("next/headers", () => ({
  cookies: async () => ({ get: (n: string) => (n === "wa_admin_session" && h.token ? { value: h.token } : undefined) }),
}));
// currentUser is wrapped in React cache(), which would memoise the first answer
// across every test in the file.
vi.mock("react", async () => {
  const actual = await vi.importActual<typeof import("react")>("react");
  return { ...actual, cache: <T,>(fn: T) => fn };
});
vi.mock("../team", () => ({
  getMemberAuthState: async () => h.member,
  verifyPassword: () => false,
}));

beforeEach(() => {
  process.env.ADMIN_USER = OWNER;
  process.env.ADMIN_JWT_SECRET = "x".repeat(40);
  delete process.env.ADMIN_TOKEN_EPOCH;
  h.token = undefined;
  h.member = null;
});

// Signs a real session for `email`, exactly as the login route would. `owner`
// is what the login route sets when checkCredentials passed; pass false for a
// session that merely carries an address.
async function signIn(email: string, role: "admin" | "lead" | "member" = "admin", owner = true) {
  const { createSession, isPlatformOwner } = await import("../auth");
  h.member = { role, tokenVersion: 0, team: null, tenantId: "t" };
  h.token = await createSession({ email, name: "", role, tokenVersion: 0, tenantId: "t", owner });
  return isPlatformOwner;
}

describe("isPlatformOwner", () => {
  it("accepts the env owner account", async () => {
    const isPlatformOwner = await signIn(OWNER);
    expect(await isPlatformOwner()).toBe(true);
  });

  it("REFUSES a session that only carries the owner's address — e.g. a member row planted under it", async () => {
    // The owner used to be "whoever's email equals ADMIN_USER". A customer
    // admin could add a member with that address, reset its 2FA, sign in as
    // it, and be handed the owner console. Owner now has to be PROVEN.
    const isPlatformOwner = await signIn(OWNER, "member", false);
    expect(await isPlatformOwner()).toBe(false);
  });

  it("REFUSES a tenant admin — same role, real session, different account", async () => {
    // The whole point. This person is legitimately an admin of their own
    // business, and holds a valid cookie. That must not reach the platform view.
    const isPlatformOwner = await signIn("admin@customer.com", "admin");
    expect(await isPlatformOwner()).toBe(false);
  });

  it("refuses a lead and a member", async () => {
    for (const role of ["lead", "member"] as const) {
      const isPlatformOwner = await signIn("person@customer.com", role);
      expect(await isPlatformOwner(), role).toBe(false);
    }
  });

  it("refuses when signed out", async () => {
    const { isPlatformOwner } = await import("../auth");
    h.token = undefined;
    expect(await isPlatformOwner()).toBe(false);
  });

  it("refuses a forged cookie signed with the wrong secret", async () => {
    const isPlatformOwner = await signIn(OWNER);
    expect(await isPlatformOwner()).toBe(true);        // control: this token works
    process.env.ADMIN_JWT_SECRET = "y".repeat(40);     // …until the secret changes
    expect(await isPlatformOwner()).toBe(false);
  });

  it("ignores case, so the owner is not locked out by their own capitalisation", async () => {
    const isPlatformOwner = await signIn("Priyesh@ScaleTrix.ai");
    expect(await isPlatformOwner()).toBe(true);
  });

  it("refuses an address that merely contains the owner's", async () => {
    // Substring matching would hand the platform to anybody who can register
    // priyesh@scaletrix.ai.evil.com.
    for (const email of [`${OWNER}.evil.com`, `x${OWNER}`, `${OWNER}@other.com`]) {
      const isPlatformOwner = await signIn(email);
      expect(await isPlatformOwner(), `should refuse ${JSON.stringify(email)}`).toBe(false);
    }
  });

  it("survives whitespace in the configured ADMIN_USER", async () => {
    // A pasted env var with a trailing space or newline locks the owner out of
    // their own account, and every screen still looks correct — the address in
    // the dashboard reads right, the session is valid, the role is admin, and
    // the only symptom is a silent redirect. This happened.
    for (const configured of [` ${OWNER}`, `${OWNER} `, `${OWNER}\n`, `  ${OWNER}  `]) {
      const isPlatformOwner = await signIn(OWNER);
      process.env.ADMIN_USER = configured;
      expect(await isPlatformOwner(), `ADMIN_USER=${JSON.stringify(configured)}`).toBe(true);
    }
  });

  it("still refuses a DIFFERENT address when ADMIN_USER has whitespace", async () => {
    // Trimming must not become "match loosely".
    const isPlatformOwner = await signIn("admin@customer.com");
    process.env.ADMIN_USER = ` ${OWNER} `;
    expect(await isPlatformOwner()).toBe(false);
  });

  it("refuses everyone when ADMIN_USER is unset, rather than everyone passing", async () => {
    const isPlatformOwner = await signIn(OWNER);
    expect(await isPlatformOwner()).toBe(true);        // control
    delete process.env.ADMIN_USER;
    expect(await isPlatformOwner()).toBe(false);
  });
});

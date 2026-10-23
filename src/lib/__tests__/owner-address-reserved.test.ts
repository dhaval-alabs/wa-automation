// The platform owner is proven, not named.
//
// Owner identity was "the session's email equals ADMIN_USER", and the owner has
// no wa_users row, so the address was free to take. Any customer admin could:
//
//   1. add a team member under the owner's address (saveUser checked nothing),
//   2. clear the owner's 2FA (DELETE /api/admin/2fa took any address),
//   3. sign in as that member — team login, no second factor enrolled,
//   4. enrol a fresh authenticator, and be issued the owner's session.
//
// Signup could do steps 1 and 3 for a stranger. Each step is now refused on its
// own, and the session itself only becomes the owner when checkCredentials (or
// an owner passkey) actually ran.
import { describe, it, expect, beforeEach, vi } from "vitest";

vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined }) }));
const dbCalls = vi.hoisted(() => ({ n: 0, row: null as Record<string, unknown> | null }));
vi.mock("../supabase", () => {
  const q: Record<string, unknown> = {};
  for (const m of ["from", "select", "eq", "insert", "update", "maybeSingle", "single"]) q[m] = () => { dbCalls.n++; return q; };
  q.then = (r: (v: unknown) => void) => r({ data: dbCalls.row, error: null });
  return { db: () => q, serviceDb: () => q };
});

import { createSession, verifySession, createPendingTicket, verifyPendingTicket, liveSessionUser } from "@/lib/auth";
import { saveUser, verifyTeamLogin, hashPassword } from "@/lib/team";
import { emailTaken } from "@/lib/signup";
import { isOwnerAddress } from "@/lib/owneremail";
import { COMPANY_TENANT_ID } from "../tenant";

const OWNER = "owner@alabs.local";

beforeEach(() => {
  process.env.ADMIN_JWT_SECRET = "x".repeat(40);
  process.env.ADMIN_USER = OWNER;
  delete process.env.ADMIN_TOKEN_EPOCH;
  dbCalls.n = 0;
  dbCalls.row = null;
});

describe("the owner's address is reserved", () => {
  it("matches however it is typed", () => {
    for (const e of [OWNER, " Owner@ALABS.local ", "OWNER@alabs.local"]) expect(isOwnerAddress(e), e).toBe(true);
    for (const e of ["owner@alabs.local.evil.com", "xowner@alabs.local", ""]) expect(isOwnerAddress(e), e).toBe(false);
  });

  it("cannot be given to a NEW team member", async () => {
    await expect(saveUser({ email: " Owner@alabs.local", name: "x", role: "member", password: "Attacker-pass-1" })).rejects.toThrow(/reserved/);
    expect(dbCalls.n).toBe(0);
  });

  // The owner already has a member row in the company workspace (created
  // before tenancy). It must keep signing in; the same address anywhere else
  // must not.
  it("signs in through the owner's own company row, as it always has", async () => {
    dbCalls.row = { id: "o", email: OWNER, active: true, role: "admin", tenant_id: COMPANY_TENANT_ID, password_hash: hashPassword("right-pass-1") };
    expect(await verifyTeamLogin(OWNER, "right-pass-1")).toMatchObject({ email: OWNER, tenantId: COMPANY_TENANT_ID });
  });

  it("refuses a row under the owner's address in any other workspace", async () => {
    dbCalls.row = { id: "x", email: OWNER, active: true, role: "admin", tenant_id: "1d569406-1585-45d2-9cf2-619299918b8f", password_hash: hashPassword("right-pass-1") };
    expect(await verifyTeamLogin(OWNER, "right-pass-1")).toBeNull();
  });

  it("reads as taken at signup", async () => {
    expect(await emailTaken("OWNER@alabs.local")).toBe(true);
  });
});

describe("owner identity has to be proven", () => {
  const base = { email: OWNER, name: "x", role: "admin" as const, tokenVersion: 0, tenantId: COMPANY_TENANT_ID };

  it("a session for the address without the proof is refused outright", async () => {
    expect(await verifySession(await createSession(base))).toBeNull();
    expect(await verifySession(await createSession({ ...base, owner: true }))).toMatchObject({ email: OWNER, owner: true });
  });

  it("a 2FA ticket becomes the owner only if it was minted after the owner's password check", async () => {
    const unproven = await verifyPendingTicket(await createPendingTicket(base, "enrol"));
    expect(unproven?.owner).toBe(false);
    expect(await liveSessionUser(OWNER, "x", unproven!.owner)).toBeNull();

    const proven = await verifyPendingTicket(await createPendingTicket({ ...base, owner: true }, "verify"));
    expect(await liveSessionUser(OWNER, "x", proven!.owner)).toMatchObject({ owner: true, tenantId: COMPANY_TENANT_ID });
  });
});

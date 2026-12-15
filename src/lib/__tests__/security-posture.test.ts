// Sign-in security, one level per ACCOUNT for the platform owner — and the
// owner's own team screen no longer lists every business's staff.
//
// Emails are synthetic.
import { describe, it, expect, vi, beforeEach } from "vitest";

const h = vi.hoisted(() => ({
  tables: {} as Record<string, { data: unknown[] | null; error: { message: string } | null }>,
  owner: true,
  me: { email: "owner@mindbird.test", tenantId: "00000000-0000-0000-0000-000000000001", role: "admin" } as Record<string, unknown> | null,
  members: [] as { email: string; name: string; role: string; tenantId: string }[],
  pageReads: [] as string[],
}));

vi.mock("../supabase", () => {
  // Pages like PostgREST: .order().range(from, to), at most 1,000 rows each.
  const client = { from: (t: string) => ({ select: () => {
    const q = {
      order: () => q,
      range: async (from: number, to: number) => {
        const tbl = h.tables[t] ?? { data: [], error: null };
        if (tbl.error) return { data: null, error: tbl.error };
        h.pageReads.push(t);
        return { data: (tbl.data ?? []).slice(from, Math.min(to + 1, from + 1000)), error: null };
      },
    };
    return q;
  } }) };
  return { serviceDb: () => client, db: () => client };
});
vi.mock("../tenant", async (orig) => ({
  ...(await orig<typeof import("../tenant")>()),
  listTenants: async () => [
    { id: "00000000-0000-0000-0000-000000000001", name: "AnalytixLabs", slug: "company", status: "active" },
    { id: "t-acme", name: "Acme Tutors", slug: "acme", status: "active" },
    { id: "t-bloom", name: "Bloom Clinic", slug: "bloom", status: "trialing" },
    { id: "t-new", name: "New Co", slug: "newco", status: "trialing" },
  ],
}));
vi.mock("@/lib/auth", () => ({
  isPlatformOwner: async () => h.owner,
  currentUser: async () => h.me,
  requireRoleAdmin: async () => true,
  mayManageAccount: async () => true,
}));
vi.mock("@/lib/routescope", () => ({ scoped: <T,>(fn: T) => fn }));
vi.mock("@/lib/team", () => ({ listUsers: async () => h.members, logActivity: () => undefined }));
vi.mock("@/lib/twofactor", () => ({
  enrolledEmails: async () => new Set(["owner@mindbird.test", "asha@acme.test"]),
  twoFactorStatus: async () => ({ available: true }),
  resetTwoFactor: async () => undefined,
}));
vi.mock("@/lib/recovery", () => ({ recoveryDirectory: async () => new Map() }));
vi.mock("@/lib/passkeys", () => ({ passkeyCounts: async () => new Map() }));

const { accountSecurity } = await import("../securitylevels");
const { securityReport } = await import("../securityposture");

const P = (role: string, twoFactor: boolean, passkeys = 0, recoveryVerified = false) => ({ role, twoFactor, passkeys, recoveryVerified });

describe("one level per account", () => {
  it("High risk: an admin is on a password alone, whatever the rest look like", () => {
    const a = accountSecurity([P("admin", false), P("admin", true, 1), P("member", true, 1)]);
    expect(a.level).toBe("high");
    expect(a.reason).toBe("1 admin signs in with only a password.");
    expect(a).toMatchObject({ admins: 2, protectedAdmins: 1 });
  });

  it("Partially secured: every admin covered, some members not", () => {
    const a = accountSecurity([P("admin", true), P("member", false), P("lead", false)]);
    expect(a.level).toBe("partial");
    expect(a.reason).toBe("Admins are covered, but 2 members have no second factor.");
  });

  it("Secured: everyone has a second factor, not everyone a passkey", () => {
    expect(accountSecurity([P("admin", true, 1), P("member", true)]).level).toBe("good");
  });

  it("Fully secured: everyone has a second factor and a passkey", () => {
    expect(accountSecurity([P("admin", true, 2), P("member", true, 1)]).level).toBe("secure");
  });

  it("a passkey on its own counts as a second factor", () => {
    expect(accountSecurity([P("admin", false, 1)]).level).toBe("secure");
  });

  it("an account nobody signs in to yet is not called secure", () => {
    expect(accountSecurity([]).level).toBe("empty");
  });

  it("a recovery number is reported, but never changes the level", () => {
    expect(accountSecurity([P("admin", false, 0, true)]).level).toBe("high");
    expect(accountSecurity([P("admin", true, 1, false)]).level).toBe("secure");
  });
});

describe("the report across every business", () => {
  beforeEach(() => {
    process.env.ADMIN_USER = "owner@mindbird.test";
    h.tables = {
      wa_users: { error: null, data: [
        { email: "asha@acme.test", role: "admin", active: true, tenant_id: "t-acme" },
        { email: "ravi@acme.test", role: "member", active: true, tenant_id: "t-acme" },
        { email: "gone@acme.test", role: "admin", active: false, tenant_id: "t-acme" },
        { email: "meena@bloom.test", role: "admin", active: true, tenant_id: "t-bloom" },
      ] },
      wa_user_2fa: { error: null, data: [
        { email: "owner@mindbird.test", confirmed_at: "2026-10-01" },
        { email: "asha@acme.test", confirmed_at: "2026-10-01" },
        { email: "ravi@acme.test", confirmed_at: null },   // started, never confirmed: not protected
      ] },
      wa_user_passkeys: { error: null, data: [{ email: "owner@mindbird.test" }] },
      wa_user_recovery: { error: null, data: [{ email: "asha@acme.test", verified_at: "2026-10-02" }] },
    };
  });

  it("gives every account a level, riskiest first, with counts and no names", async () => {
    const r = await securityReport();
    expect(r.available).toBe(true);
    expect(r.accounts.map(a => [a.name, a.level])).toEqual([
      ["Bloom Clinic", "high"], ["Acme Tutors", "partial"], ["AnalytixLabs", "secure"], ["New Co", "empty"],
    ]);
    expect(r.accounts.find(a => a.name === "Acme Tutors")).toMatchObject({ people: 2, protectedPeople: 1, admins: 1, protectedAdmins: 1, withRecovery: 1 });
    expect(JSON.stringify(r)).not.toMatch(/@acme\.test|@bloom\.test|owner@/);
  });

  it("leaves out people who can't sign in", async () => {
    const acme = (await securityReport()).accounts.find(a => a.name === "Acme Tutors")!;
    expect(acme.admins).toBe(1);   // the deactivated admin isn't counted against them
  });

  it("counts the platform owner as the company's admin", async () => {
    const company = (await securityReport()).accounts.find(a => a.name === "AnalytixLabs")!;
    expect(company).toMatchObject({ people: 1, admins: 1, withPasskey: 1 });
  });

  it("reads past PostgREST's 1,000-row cap instead of dropping everyone after it", async () => {
    h.tables.wa_users = { error: null, data: Array.from({ length: 2500 }, (_, i) => ({ email: `m${i}@acme.test`, role: i === 2400 ? "admin" : "member", active: true, tenant_id: "t-acme" })) };
    h.pageReads = [];
    const acme = (await securityReport()).accounts.find(a => a.name === "Acme Tutors")!;
    expect(acme.people).toBe(2500);
    expect(acme.level).toBe("high");   // the admin is row 2,401: only seen by reading on
    expect(h.pageReads.filter(t => t === "wa_users")).toHaveLength(3);
  });

  it("claims nothing when a security table can't be read", async () => {
    h.tables.wa_user_2fa = { data: null, error: { message: "relation does not exist" } };
    const r = await securityReport();
    expect(r).toMatchObject({ available: false, accounts: [] });
    expect(r.problem).toMatch(/two-factor \(0079\)/);
  });
});

describe("who can see it", () => {
  it("the every-account report is owner-only", async () => {
    h.owner = false;
    const { GET } = await import("../../app/api/owner/security/route");
    expect((await GET()).status).toBe(403);
    h.owner = true;
  });

  it("the owner's own team screen lists only their own workspace now", async () => {
    h.owner = true;
    h.members = [
      { email: "dev@mindbird.test", name: "Dev", role: "member", tenantId: "00000000-0000-0000-0000-000000000001" },
      { email: "asha@acme.test", name: "Asha", role: "admin", tenantId: "t-acme" },
      { email: "meena@bloom.test", name: "Meena", role: "admin", tenantId: "t-bloom" },
    ];
    const { GET } = await import("../../app/api/admin/2fa/route");
    const d = await (await (GET as unknown as () => Promise<Response>)()).json();
    expect(d.users.map((u: { email: string }) => u.email)).toEqual(["owner@mindbird.test", "dev@mindbird.test"]);
    expect(d.ownerSecurityPage).toBe(true);
  });

  it("once the owner works in their own business, Analytix Labs' 2FA list no longer shows the owner's account", async () => {
    // Before 9 Dec the owner worked inside Analytix Labs, so its list carried
    // an "Owner" row. Since the owner moved to MindBird.in (OWNER_TENANT_ID)
    // that row belongs on MindBird.in's list, not on a customer's (15 Dec).
    const COMPANY = "00000000-0000-0000-0000-000000000001";
    const OWNER_HOME = "33333333-3333-3333-3333-333333333333";
    process.env.OWNER_TENANT_ID = OWNER_HOME;
    const before = { owner: h.owner, me: h.me, members: h.members };
    try {
      h.owner = false;
      h.me = { email: "dev@mindbird.test", tenantId: COMPANY, role: "admin" };
      h.members = [{ email: "dev@mindbird.test", name: "Dev", role: "admin", tenantId: COMPANY }];
      const { GET } = await import("../../app/api/admin/2fa/route");
      const al = await (await (GET as unknown as () => Promise<Response>)()).json();
      expect(al.users.map((u: { email: string }) => u.email)).toEqual(["dev@mindbird.test"]);
      // Control: the owner's own business still lists it.
      h.owner = true;
      h.me = { email: "owner@mindbird.test", tenantId: OWNER_HOME, role: "admin" };
      h.members = [];
      const mine = await (await (GET as unknown as () => Promise<Response>)()).json();
      expect(mine.users.map((u: { email: string }) => u.email)).toEqual(["owner@mindbird.test"]);
    } finally {
      delete process.env.OWNER_TENANT_ID;
      Object.assign(h, before);
    }
  });

  it("a business's admin still sees exactly their own team", async () => {
    h.owner = false;
    h.me = { email: "asha@acme.test", tenantId: "t-acme", role: "admin" };
    const { GET } = await import("../../app/api/admin/2fa/route");
    const d = await (await (GET as unknown as () => Promise<Response>)()).json();
    expect(d.users.map((u: { email: string }) => u.email)).toEqual(["asha@acme.test"]);
    expect(d.ownerSecurityPage).toBe(false);
  });
});

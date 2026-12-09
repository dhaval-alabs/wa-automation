// Self-serve tenant signup.
//
// This is the first PUBLIC write path in the product that creates rows nobody
// asked for, so most of what is asserted here is refusal rather than success:
//
//   • it does nothing at all unless MINDBIRD_SIGNUP=open
//   • it will not create a business until the WhatsApp number is proved
//   • it will not take an email that is already a login, because
//     wa_users.email is the GLOBAL login identity and a duplicate would either
//     fail the insert or make one of the two accounts unreachable
//   • the first admin is filed under the NEW tenant, not the company
//
// That last one is the quiet one. There is no tenant context during signup, so
// the column default would attribute the platform's first customer to Analytix
// Labs — and the symptom is not an error, it is a stranger appearing in the
// company's own team list.
import { describe, it, expect, vi, beforeEach } from "vitest";

const COMPANY = "00000000-0000-0000-0000-000000000001";
const NEW_TENANT = "99999999-9999-9999-9999-999999999999";

let users: Record<string, unknown>[] = [];
let tenantRows: Record<string, unknown>[] = [];
let otpValid: { valid: boolean; reason?: string } = { valid: true };
let insertUserFails = false;

vi.mock("../otp", () => ({
  verifyOtp: async () => otpValid,
  issueOtp: async () => ({ success: true }),
  OTP_EXPIRY_MINUTES: 10,
}));
// Account codes go out from the platform's number (accountcodes.ts); here they
// pass straight to the code stub above, which is what this file checks.
vi.mock("../accountcodes", async () => {
  const otp = await import("../otp");
  return { sendAccountCode: (p: string) => otp.issueOtp(p), checkAccountCode: (p: string, c: string) => otp.verifyOtp(p, c) };
});
vi.mock("../team", () => ({ hashPassword: (p: string) => `hashed:${p}` }));
vi.mock("../tenantadmin", async (orig) => {
  const actual = await orig<typeof import("../tenantadmin")>();
  return {
    ...actual,
    createTenant: async (input: { name: string; slug: string; trialEndsAt?: string | null }) => {
      const t = { id: NEW_TENANT, name: input.name, slug: input.slug, status: "trialing",
                  createdAt: "2026-09-18T00:00:00Z", plan: null, trialEndsAt: input.trialEndsAt ?? null,
                  renewsAt: null, graceUntil: null, gstin: null, notes: "" };
      tenantRows.push(t);
      return t;
    },
  };
});
vi.mock("../supabase", () => ({
  serviceDb: () => ({
    from: (table: string) => {
      let col = "", val: unknown = null;
      const api: Record<string, unknown> = {
        select: () => api,
        eq: (c: string, v: unknown) => { col = c; val = v; return api; },
        maybeSingle: async () => {
          const store = table === "wa_users" ? users : tenantRows;
          return { data: store.find(r => r[col] === val) ?? null, error: null };
        },
        insert: (row: Record<string, unknown>) => ({
          select: () => ({
            single: async () => {
              if (insertUserFails) return { data: null, error: { message: "insert failed" } };
              const saved = { id: "u1", ...row };
              users.push(saved);
              return { data: saved, error: null };
            },
          }),
        }),
      };
      return api;
    },
  }),
  db: () => ({ from: () => ({}) }),
}));

const GOOD = {
  businessName: "Acme Advisory", yourName: "Priya", email: "priya@acme.com",
  password: "a-long-enough-password", phone: "919876543210", code: "123456",
};

beforeEach(() => {
  users = []; tenantRows = []; otpValid = { valid: true }; insertUserFails = false;
  process.env.MINDBIRD_SIGNUP = "open";
  // Signup is gated on being able to DELIVER an email as well as on the flag
  // (0095): an address nobody can prove is a permanent claim on someone else's
  // identity. Every test below that expects signup to work therefore needs a
  // working transport, the same as production would.
  process.env.RESEND_API_KEY = "test-key";
  process.env.MAIL_FROM = "Mindbird <hello@example.com>";
  vi.resetModules();
});

describe("the switch", () => {
  it("refuses outright unless MINDBIRD_SIGNUP=open", async () => {
    for (const v of ["", "off", "true", "1", "yes", "OPEN "]) {
      process.env.MINDBIRD_SIGNUP = v;
      vi.resetModules();
      const { signupOpen } = await import("../signup");
      expect(signupOpen(), JSON.stringify(v)).toBe(v.trim().toLowerCase() === "open");
    }
  });

  it("creates nothing while closed", async () => {
    delete process.env.MINDBIRD_SIGNUP;
    const { signup } = await import("../signup");
    await expect(signup(GOOD)).rejects.toThrow(/closed/i);
    expect(tenantRows).toHaveLength(0);
    expect(users).toHaveLength(0);
  });
});

describe("validation", () => {
  it("names the field it is complaining about", async () => {
    const { validate } = await import("../signup");
    expect(validate({ ...GOOD, businessName: " " })?.field).toBe("businessName");
    expect(validate({ ...GOOD, yourName: "" })?.field).toBe("yourName");
    expect(validate({ ...GOOD, email: "not-an-email" })?.field).toBe("email");
    expect(validate({ ...GOOD, password: "short" })?.field).toBe("password");
    expect(validate(GOOD)).toBeNull();
  });

  it("requires a long password rather than a fiddly one", async () => {
    const { validate } = await import("../signup");
    expect(validate({ ...GOOD, password: "Ab1!x" })?.field).toBe("password");
    expect(validate({ ...GOOD, password: "all lowercase but long enough" })).toBeNull();
  });

  it("refuses a business name that cannot become a web address", async () => {
    const { validate } = await import("../signup");
    expect(validate({ ...GOOD, businessName: "!!!" })?.field).toBe("businessName");
  });
});

describe("the phone must be proved", () => {
  it("creates nothing when the code is wrong", async () => {
    otpValid = { valid: false, reason: "mismatch" };
    const { signup } = await import("../signup");
    await expect(signup(GOOD)).rejects.toThrow(/not right/i);
    expect(tenantRows).toHaveLength(0);
    expect(users).toHaveLength(0);
  });

  it("explains an expired code differently from a wrong one", async () => {
    otpValid = { valid: false, reason: "expired" };
    const { signup } = await import("../signup");
    await expect(signup(GOOD)).rejects.toThrow(/expired/i);
  });

  it("checks the code BEFORE creating anything", async () => {
    // If the tenant were created first, a wrong code would leave an empty
    // business and a taken slug behind on every failed attempt.
    otpValid = { valid: false };
    const { signup } = await import("../signup");
    await expect(signup(GOOD)).rejects.toThrow();
    expect(tenantRows, "a tenant was created despite a bad code").toHaveLength(0);
  });
});

describe("the email is the global login identity", () => {
  it("refuses one that is already in use", async () => {
    users = [{ id: "existing", email: "priya@acme.com" }];
    const { signup } = await import("../signup");
    await expect(signup(GOOD)).rejects.toThrow(/already has an account/i);
    expect(tenantRows).toHaveLength(0);
  });

  it("matches case-insensitively", async () => {
    users = [{ id: "existing", email: "priya@acme.com" }];
    const { signup } = await import("../signup");
    await expect(signup({ ...GOOD, email: "PRIYA@Acme.com" })).rejects.toThrow(/already has an account/i);
  });
});

describe("what gets created", () => {
  it("files the first admin under the NEW tenant, never the company", async () => {
    const { signup } = await import("../signup");
    const r = await signup(GOOD);
    expect(r.tenant.id).toBe(NEW_TENANT);
    const admin = users[0];
    expect(admin.tenant_id, "the first admin was filed under the wrong tenant").toBe(NEW_TENANT);
    expect(admin.tenant_id).not.toBe(COMPANY);
    expect(admin.role).toBe("admin");
    expect(admin.active).toBe(true);
  });

  it("never stores the password as typed", async () => {
    const { signup } = await import("../signup");
    await signup(GOOD);
    expect(users[0].password_hash).toBe(`hashed:${GOOD.password}`);
    expect(JSON.stringify(users[0])).not.toContain(GOOD.password.slice(0, 8) + "\"");
  });

  it("starts a trial rather than an active subscription", async () => {
    const { signup, TRIAL_DAYS } = await import("../signup");
    const r = await signup(GOOD);
    expect(r.tenant.status).toBe("trialing");
    const days = Math.round((Date.parse(r.tenant.trialEndsAt!) - Date.now()) / 86_400_000);
    expect(days).toBe(TRIAL_DAYS);
  });

  it("gives a clear instruction when the workspace exists but its login does not", async () => {
    // The worst outcome here: a business nobody can get into. The message has
    // to be actionable, because a second attempt fails on the slug and looks
    // like an unrelated bug.
    insertUserFails = true;
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    const { signup } = await import("../signup");
    await expect(signup(GOOD)).rejects.toThrow(/contact support and quote acme-advisory/i);
    expect(spy).toHaveBeenCalled();
    spy.mockRestore();
  });
});

describe("slug allocation", () => {
  it("derives one from the business name", async () => {
    const { signup } = await import("../signup");
    const r = await signup(GOOD);
    expect(r.tenant.slug).toBe("acme-advisory");
  });

  it("suffixes rather than refusing when the name is taken", async () => {
    // Two businesses genuinely can share a name, and making the second invent
    // a web address to get past a form is a poor first impression.
    tenantRows = [{ id: "t1", slug: "acme-advisory" }];
    const { signup } = await import("../signup");
    const r = await signup(GOOD);
    expect(r.tenant.slug).toBe("acme-advisory-2");
  });

  it("keeps going past several collisions", async () => {
    tenantRows = [
      { id: "t1", slug: "acme-advisory" },
      { id: "t2", slug: "acme-advisory-2" },
      { id: "t3", slug: "acme-advisory-3" },
    ];
    const { signup } = await import("../signup");
    expect((await signup(GOOD)).tenant.slug).toBe("acme-advisory-4");
  });
});

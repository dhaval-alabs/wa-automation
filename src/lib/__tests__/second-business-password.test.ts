// Business B's owner can get back into their account.
//
// A self-serve owner has no WhatsApp recovery number unless signup saved the
// one it had just proved, and their email is confirmed by the signup link.
// Until 26 Nov 2026 "Forgot password" reached nobody in that position. These
// run the real signup → recovery → forgot-password → reset path for B over an
// in-memory database; only the edges (mail, WhatsApp OTP sending, the tenant
// register) are stubbed. See second-business-isolation.test.ts for the rest.
import { describe, it, expect, vi, beforeEach } from "vitest";

process.env.ADMIN_JWT_SECRET = "test-secret-test-secret-test-secret-0123456789";

const B = "bbbbbbbb-0000-4000-8000-00000000000b";

const H = vi.hoisted(() => ({
  tables: new Map<string, Record<string, unknown>[]>(),
  mail: [] as { to: string; subject: string; text: string }[],
  otpSent: [] as string[],
  seq: 0,
}));

vi.mock("../supabase", () => {
  type R = Record<string, unknown>;
  const rows = (t: string) => { if (!H.tables.has(t)) H.tables.set(t, []); return H.tables.get(t)!; };
  function from(table: string) {
    let op: "select" | "update" | "insert" | "upsert" = "select";
    let payload: R | R[] | null = null;
    let onConflict = "";
    const preds: ((r: R) => boolean)[] = [];
    const b: Record<string, unknown> = {};
    Object.assign(b, {
      select: () => b,
      update: (p: R) => { op = "update"; payload = p; return b; },
      insert: (p: R | R[]) => { op = "insert"; payload = p; return b; },
      upsert: (p: R | R[], o?: { onConflict?: string }) => { op = "upsert"; payload = p; onConflict = o?.onConflict ?? ""; return b; },
      eq: (c: string, v: unknown) => { preds.push(r => r[c] === v); return b; },
      order: () => b, limit: () => b,
      maybeSingle: () => run().then(({ data }) => ({ data: (data as R[])[0] ?? null, error: null })),
      single: () => run().then(({ data }) => ({ data: (data as R[])[0] ?? null, error: null })),
      then: (res: (v: unknown) => unknown, rej: (e: unknown) => unknown) => run().then(res, rej),
    });
    async function run(): Promise<{ data: unknown; error: unknown }> {
      const all = rows(table);
      const hit = () => all.filter(r => preds.every(p => p(r)));
      if (op === "select") return { data: hit(), error: null };
      if (op === "update") { const h = hit(); for (const r of h) Object.assign(r, payload); return { data: h, error: null }; }
      const list: R[] = (Array.isArray(payload) ? payload : [payload!]).map(r => ({ id: `${table}-${++H.seq}`, ...r }));
      if (op === "upsert" && onConflict) {
        for (const r of list) {
          const ex = all.find(e => onConflict.split(",").every(k => e[k] === r[k]));
          if (ex) Object.assign(ex, r); else all.push(r);
        }
        return { data: list, error: null };
      }
      all.push(...list);
      return { data: list, error: null };
    }
    return b;
  }
  // The 0059 OTP RPCs: cooldown + daily cap on send, attempt cap on check.
  const rpc = async (fn: string, a: R) => {
    const codes = rows("wa_otp_codes");
    const now = Date.parse(a.p_now as string);
    const row = codes.find(r => r.phone === a.p_phone);
    if (fn === "otp_reserve_send") {
      if (row && now - (row.last_sent_at as number) < (a.p_cooldown_s as number) * 1000) return { data: [{ allowed: false, reason: "cooldown" }], error: null };
      const next = { phone: a.p_phone, code_hash: a.p_hash, expires_at: a.p_expires, attempts: 0, last_sent_at: now };
      if (row) Object.assign(row, next); else codes.push(next);
      return { data: [{ allowed: true, reason: "ok" }], error: null };
    }
    if (fn === "otp_claim_attempt") {
      if (!row || !row.code_hash) return { data: [{ ok: false, reason: "no_active_code" }], error: null };
      if (Date.parse(row.expires_at as string) < now) return { data: [{ ok: false, reason: "expired" }], error: null };
      if ((row.attempts as number) >= (a.p_max as number)) return { data: [{ ok: false, reason: "too_many_attempts" }], error: null };
      row.attempts = (row.attempts as number) + 1;
      return { data: [{ ok: true, out_hash: row.code_hash }], error: null };
    }
    throw new Error(`unexpected rpc ${fn}`);
  };
  const client = { from, rpc };
  return { db: () => client, serviceDb: () => client, setTenantClientResolver: () => {} };
});
vi.mock("../mail", async (orig) => ({
  ...(await orig<typeof import("../mail")>()),
  mailConfigured: () => true,
  mailProblem: () => null,
  sendMail: async (m: { to: string; subject: string; text: string }) => { H.mail.push(m); return { ok: true, transport: "resend" }; },
}));
vi.mock("../otp", async (orig) => ({
  ...(await orig<typeof import("../otp")>()),
  verifyOtp: async () => ({ valid: true }),                                         // signup's phone proof
  issueOtp: async (phone: string) => { H.otpSent.push(phone); return { success: true }; },
}));
// Account codes go out from the platform's number (accountcodes.ts); here they
// pass straight to the code stub above, which is what this file checks.
vi.mock("../accountcodes", async () => {
  const otp = await import("../otp");
  return { sendAccountCode: (p: string) => otp.issueOtp(p), checkAccountCode: (p: string, c: string) => otp.verifyOtp(p, c) };
});
vi.mock("../tenantadmin", async (orig) => ({
  ...(await orig<typeof import("../tenantadmin")>()),
  createTenant: async (input: { name: string; slug: string }) => ({
    id: B, name: input.name, slug: input.slug, status: "trialing", createdAt: "2026-11-26T00:00:00Z",
    plan: null, trialEndsAt: null, renewsAt: null, graceUntil: null, gstin: null, deletedAt: null, purgeAfter: null, notes: "",
  }),
}));
vi.mock("@/lib/routescope", () => ({ scoped: <T,>(fn: T) => fn }));
vi.mock("@/lib/loginthrottle", () => ({ loginThrottle: async () => ({ allowed: true }), recordLoginFailure: async () => {} }));

const { signup } = await import("../signup");
const { verifyPassword } = await import("../team");
const { POST: FORGOT } = await import("../../app/api/admin/login/forgot/route");
const { POST: VERIFY } = await import("../../app/api/admin/login/forgot/verify/route");

const EMAIL = "owner@second-business.example";
const PHONE = "919812345678";
const forgot = (identifier: string) => FORGOT(new Request("https://x/api/admin/login/forgot", { method: "POST", body: JSON.stringify({ identifier }) }));
const reset = (identifier: string, code: string, password: string) =>
  VERIFY(new Request("https://x/api/admin/login/forgot/verify", { method: "POST", body: JSON.stringify({ identifier, code, password }) }));
const codeFrom = (text: string) => /^\s{4}(\d{6})$/m.exec(text)?.[1];
const t = (name: string) => { if (!H.tables.has(name)) H.tables.set(name, []); return H.tables.get(name)!; };
const user = () => t("wa_users").find(u => u.email === EMAIL)!;

beforeEach(() => {
  H.tables.clear(); H.mail.length = 0; H.otpSent.length = 0; H.seq = 0;
  process.env.MINDBIRD_SIGNUP = "open";
});

describe("B signs up", () => {
  it("the phone signup proved is saved as B's verified recovery number, and the owner is filed under B", async () => {
    const r = await signup({ businessName: "Second Business", yourName: "Ravi", email: EMAIL, password: "first-password-123", phone: `+${PHONE}`, code: "123456" });
    expect(r.tenant.id).toBe(B);
    expect(user().tenant_id).toBe(B);
    const rec = t("wa_user_recovery").find(x => x.email === EMAIL);
    expect(rec).toMatchObject({ phone: PHONE, set_by: "self" });
    expect(rec!.verified_at).toBeTruthy();

    // ...so "Forgot password" reaches it on WhatsApp, and sends no email.
    await forgot(EMAIL);
    expect(H.otpSent).toEqual([PHONE]);
    expect(H.mail).toEqual([]);
  });
});

describe("B's owner with no recovery phone", () => {
  const seedOwner = (confirmed: boolean) => t("wa_users").push({
    id: "u-b", email: EMAIL, name: "Ravi", role: "admin", active: true, tenant_id: B, token_version: 0,
    password_hash: "scrypt-old", email_verified_at: confirmed ? "2026-11-20T10:00:00Z" : null,
  });

  it("confirmed email: a 6-digit code is emailed, and the reset with it works", async () => {
    seedOwner(true);
    await forgot(EMAIL);
    expect(H.otpSent).toEqual([]);
    expect(H.mail).toHaveLength(1);
    expect(H.mail[0].to).toBe(EMAIL);
    const code = codeFrom(H.mail[0].text);
    expect(code).toMatch(/^\d{6}$/);
    expect(H.mail[0].text).not.toMatch(/https?:\/\//);   // a code, not a link

    const res = await reset(EMAIL, code!, "brand-new-password-456");
    expect(res.status).toBe(200);
    expect(verifyPassword("brand-new-password-456", user().password_hash as string)).toBe(true);
    expect(user().token_version).toBe(1);                 // every older session signed out
    expect(user().tenant_id).toBe(B);

    // The audit entry is B's, not the company's (the route has no session to say so).
    await new Promise(r => setTimeout(r, 0));
    const log = t("wa_activity_log").filter(e => e.action === "auth.password.reset");
    expect(log).toHaveLength(1);
    expect(log[0].tenant_id).toBe(B);
  });

  it("unconfirmed email: nothing is sent at all, and no code works", async () => {
    seedOwner(false);
    const res = await forgot(EMAIL);
    expect(res.status).toBe(200);                         // same answer either way
    expect(H.mail).toEqual([]);
    expect(H.otpSent).toEqual([]);
    expect((await reset(EMAIL, "000000", "brand-new-password-456")).status).toBe(400);
    expect(user().password_hash).toBe("scrypt-old");
  });
});

// One-time codes: business B and the company (A) sending a code to the SAME
// customer must never overwrite, guess against, or consume each other's code.
//
// wa_otp_codes is keyed (tenant_id, phone) since 0087, but the 0059 functions
// found the row by `phone` alone. The fake database below implements both
// signatures exactly as the SQL does: the 0059 one (no p_tenant_id) matches the
// first row with that phone whoever owns it — which is what the unconfined
// company client, and everybody with enforcement off, got — and the 0131 one
// matches (p_tenant_id, phone). So these pass only if the code names the
// business (otp.ts otpTenantId / otpRpc). Each isolation check has a positive
// control so an empty answer cannot pass for a correct one.
import { describe, it, expect, vi, beforeEach } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

process.env.ADMIN_JWT_SECRET = "test-secret-test-secret-test-secret-0123456789";
process.env.OTP_API_SECRET = "otp-test-secret";

const COMPANY = "00000000-0000-0000-0000-000000000001";
const B = "bbbbbbbb-0000-4000-8000-00000000000b";

const H = vi.hoisted(() => ({
  codes: [] as Record<string, unknown>[],
  users: [] as Record<string, unknown>[],
  ctx: { tenant: null as string | null },
  rpcCalls: [] as { fn: string; args: Record<string, unknown> }[],
  newSignatureMissing: false,
  sent: [] as { phone: string; code: string }[],
  mail: [] as { to: string; text: string }[],
}));

vi.mock("../supabase", () => {
  type R = Record<string, unknown>;
  const COMPANY_ID = "00000000-0000-0000-0000-000000000001";
  const rpc = async (fn: string, a: R) => {
    H.rpcCalls.push({ fn, args: a });
    const scoped = "p_tenant_id" in a;
    if (scoped && H.newSignatureMissing) return { data: null, error: { code: "PGRST202", message: "function not in schema cache" } };
    // 0059: `where phone = p_phone` — any business's row. 0131: that business's only.
    const t = scoped ? (a.p_tenant_id as string) : (H.ctx.tenant ?? COMPANY_ID);
    const row = scoped
      ? H.codes.find(r => r.tenant_id === t && r.phone === a.p_phone)
      : H.codes.find(r => r.phone === a.p_phone);
    const now = Date.parse(a.p_now as string);
    if (fn === "otp_reserve_send") {
      if (row && now - (row.last_sent_at as number) < (a.p_cooldown_s as number) * 1000) return { data: [{ allowed: false, retry_after: 1, reason: "cooldown" }], error: null };
      const next = { code_hash: a.p_hash, expires_at: a.p_expires, attempts: 0, last_sent_at: now, sends_today: 1, sends_day: new Date(now).toISOString().slice(0, 10) };
      if (row) Object.assign(row, next); else H.codes.push({ tenant_id: t, phone: a.p_phone, ...next });
      return { data: [{ allowed: true, retry_after: 0, reason: "ok" }], error: null };
    }
    if (fn === "otp_claim_attempt") {
      if (!row || !row.code_hash) return { data: [{ ok: false, out_hash: "", reason: "no_active_code" }], error: null };
      if (Date.parse(row.expires_at as string) < now) return { data: [{ ok: false, out_hash: "", reason: "expired" }], error: null };
      if ((row.attempts as number) >= (a.p_max as number)) return { data: [{ ok: false, out_hash: "", reason: "too_many_attempts" }], error: null };
      row.attempts = (row.attempts as number) + 1;
      return { data: [{ ok: true, out_hash: row.code_hash, reason: "claimed" }], error: null };
    }
    throw new Error(`unexpected rpc ${fn}`);
  };
  function from(table: string) {
    const rows = table === "wa_otp_codes" ? H.codes : table === "wa_users" ? H.users : [];
    let op: "select" | "update" = "select";
    let payload: R = {};
    const preds: ((r: R) => boolean)[] = [];
    const b: Record<string, unknown> = {};
    const run = async () => {
      const hit = rows.filter(r => preds.every(p => p(r)));
      if (op === "update") for (const r of hit) Object.assign(r, payload);
      return { data: hit, error: null };
    };
    Object.assign(b, {
      select: () => b,
      update: (p: R) => { op = "update"; payload = p; return b; },
      eq: (c: string, v: unknown) => { preds.push(r => r[c] === v); return b; },
      not: (c: string, _o: string, v: string) => { preds.push(r => !String(r[c]).startsWith(v.replace(/%$/, ""))); return b; },
      maybeSingle: () => run().then(({ data }) => ({ data: data[0] ?? null, error: null })),
      then: (res: (v: unknown) => unknown, rej: (e: unknown) => unknown) => run().then(res, rej),
    });
    return b;
  }
  const client = { from, rpc };
  return { db: () => client, serviceDb: () => client, setTenantClientResolver: () => {} };
});
vi.mock("../store", () => ({ getSetting: async (_k: string, fb: unknown) => fb, setSetting: async () => {} }));
vi.mock("../channels", () => ({ credsFor: async () => undefined }));
vi.mock("../whatsapp", () => ({
  sendAuthTemplate: async (phone: string, _t: string, _l: string, code: string) => { H.sent.push({ phone, code }); return { id: "wamid.x" }; },
}));
vi.mock("../mail", () => ({
  mailConfigured: () => true,
  sendMail: async (m: { to: string; text: string }) => { H.mail.push(m); return { ok: true, transport: "resend" }; },
}));

await import("../tenantcontext");
const { tenantStore, callerStore } = await import("../tenantstore");
const { issueOtp, verifyOtp, otpStatus } = await import("../otp");
const { sendResetEmailCode, resetWithEmailCode } = await import("../passwordreset");

// Enforcement ON: a context naming the tenant (the company's is unconfined).
const as = <T,>(tenant: string, fn: () => Promise<T>) => {
  H.ctx.tenant = tenant;
  return tenantStore.run({ tenantId: tenant, client: {} as never }, fn).finally(() => { H.ctx.tenant = null; });
};
// Enforcement OFF: B's API-key request records B as the caller and nothing else.
const asCallerOff = <T,>(tenant: string, fn: () => Promise<T>) => callerStore.run(tenant, fn);

const PHONE = "919876543210";
const lastCode = () => H.sent[H.sent.length - 1].code;
const rowOf = (tenant: string, phone = PHONE) => H.codes.find(r => r.tenant_id === tenant && r.phone === phone);

beforeEach(() => {
  H.codes.length = 0; H.users.length = 0; H.rpcCalls.length = 0; H.sent.length = 0; H.mail.length = 0;
  H.newSignatureMissing = false; H.ctx.tenant = null;
});

describe("the same customer gets a code from the company and from B", () => {
  for (const [mode, asB] of [["enforcement on", (fn: () => Promise<unknown>) => as(B, fn)], ["enforcement off", (fn: () => Promise<unknown>) => asCallerOff(B, fn)]] as const) {
    it(`B's send never overwrites the company's live code (${mode})`, async () => {
      expect((await as(COMPANY, () => issueOtp(PHONE))).success).toBe(true);
      const companyCode = lastCode();
      expect((await asB(() => issueOtp(PHONE)) as { success?: boolean }).success).toBe(true);   // not blocked by A's cooldown either
      const bCode = lastCode();

      expect(rowOf(COMPANY)).toBeDefined();
      expect(rowOf(B)).toBeDefined();
      // Each business's code works for that business only.
      expect((await as(COMPANY, () => verifyOtp(PHONE, companyCode))).valid).toBe(true);
      expect((await asB(() => verifyOtp(PHONE, bCode)) as { valid: boolean }).valid).toBe(true);   // control
    });
  }

  it("B's wrong guesses and B's successful verify never touch the company's code", async () => {
    await as(COMPANY, () => issueOtp(PHONE));
    const companyCode = lastCode();
    await as(B, () => issueOtp(PHONE));
    const bCode = lastCode();
    const wrong = bCode === "0000" ? "1111" : "0000";

    expect((await as(B, () => verifyOtp(PHONE, wrong))).valid).toBe(false);
    expect((await as(B, () => verifyOtp(PHONE, bCode))).valid).toBe(true);
    expect(rowOf(COMPANY)!.attempts).toBe(0);           // no guess counted against A
    expect(rowOf(COMPANY)!.code_hash).not.toBe("");     // not consumed by B's success
    expect(rowOf(B)!.code_hash).toBe("");               // control: B's own code is spent
    expect((await as(COMPANY, () => verifyOtp(PHONE, companyCode))).valid).toBe(true);
  });

  it("a code issued by one business cannot be verified as the other", async () => {
    await as(B, () => issueOtp(PHONE));
    const bCode = lastCode();
    expect((await as(COMPANY, () => verifyOtp(PHONE, bCode))).valid).toBe(false);
    expect((await as(B, () => verifyOtp(PHONE, bCode))).valid).toBe(true);   // control
  });

  it("names the business on every call: the context's, else the caller's, else the company", async () => {
    await as(B, () => issueOtp(PHONE));
    await asCallerOff(B, () => issueOtp("919811111111"));
    await issueOtp("919822222222");                    // no session at all: signup / sign-in recovery
    expect(H.rpcCalls.map(c => c.args.p_tenant_id)).toEqual([B, B, COMPANY]);
  });

  it("the OTP settings card counts the asking business's sends only", async () => {
    await as(COMPANY, () => issueOtp(PHONE));
    await as(B, () => issueOtp(PHONE));
    await as(B, () => issueOtp("919811111111"));
    expect((await as(COMPANY, () => otpStatus())).sendsToday).toBe(1);
    expect((await as(B, () => otpStatus())).sendsToday).toBe(2);
  });
});

describe("deployed before migration 0131", () => {
  it("falls back to the 0059 functions, so codes still send and verify", async () => {
    H.newSignatureMissing = true;
    expect((await as(COMPANY, () => issueOtp(PHONE))).success).toBe(true);
    const code = lastCode();
    expect((await as(COMPANY, () => verifyOtp(PHONE, code))).valid).toBe(true);
    expect((await as(COMPANY, () => verifyOtp(PHONE, code))).valid).toBe(false);   // still single use
    expect(H.rpcCalls.some(c => !("p_tenant_id" in c.args))).toBe(true);
  });
});

describe("emailed password-reset codes are platform-level: filed under the company", () => {
  const EMAIL = "owner@second-business.example";
  beforeEach(() => {
    H.users.push({ id: "u-b", email: EMAIL, name: "Ravi", tenant_id: B, active: true, email_verified_at: "2026-11-20T10:00:00Z", token_version: 0 });
  });

  it("even when asked from inside B's context, the row and the RPCs name the company", async () => {
    expect(await as(B, () => sendResetEmailCode(EMAIL))).toBe(true);
    const row = H.codes.find(r => r.phone === `email:${EMAIL}`);
    expect(row?.tenant_id).toBe(COMPANY);
    expect(H.rpcCalls.every(c => c.args.p_tenant_id === COMPANY)).toBe(true);

    const code = /^\s{4}(\d{6})$/m.exec(H.mail[0].text)![1];
    expect((await resetWithEmailCode(EMAIL, code, "brand-new-password-456")).outcome).toBe("ok");
    expect(row!.code_hash).toBe("");                   // spent
    expect(H.rpcCalls.every(c => c.args.p_tenant_id === COMPANY)).toBe(true);
  });
});

describe("migration 0131", () => {
  const sql = readFileSync(join(process.cwd(), "supabase/migrations/0131_otp_tenant_scoped.sql"), "utf8");
  const code = sql.replace(/--.*$/gm, "");

  it("adds per-business overloads that read and write (tenant, phone) only", () => {
    expect(code).toMatch(/create or replace function otp_reserve_send\(\s*p_tenant_id uuid, p_phone text/);
    expect(code).toMatch(/create or replace function otp_claim_attempt\(\s*p_tenant_id uuid, p_phone text/);
    const touches = code.match(/(where|update wa_otp_codes set[\s\S]*?where)[^;]*phone = p_phone/g) ?? [];
    expect(touches.length).toBeGreaterThanOrEqual(5);
    for (const w of touches) expect(w).toMatch(/tenant_id = t and phone = p_phone/);
    expect(code).toMatch(/insert into wa_otp_codes\(tenant_id, phone/);
  });

  it("refuses a tenant other than the confined caller's", () => {
    expect(code.match(/current_tenant\(\) is not null and t <> current_tenant\(\)/g)).toHaveLength(2);
  });

  it("keeps the 0059 signatures working, and is safe to re-run on live data", () => {
    expect(code).toMatch(/create or replace function otp_reserve_send\(\s*p_phone text, p_hash text, p_expires timestamptz,\s*p_cooldown_s int, p_daily_cap int, p_now timestamptz\s*\)/);
    expect(code).toMatch(/create or replace function otp_claim_attempt\(\s*p_phone text, p_max int, p_now timestamptz\s*\)/);
    expect(code).not.toMatch(/\bdrop\b|\balter table\b|\bdelete from\b|\btruncate\b/i);
    expect(code.match(/create (?!or replace)/gi)).toBeNull();
  });
});

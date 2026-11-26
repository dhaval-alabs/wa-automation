// "Forgot password" for someone who never gave a WhatsApp recovery number:
// a code emailed to their CONFIRMED sign-in address, typed on the same
// "code + new password" step as the WhatsApp code (26 Nov 2026 — a link was
// tried first and rejected: the screen is built around a code).
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";

process.env.ADMIN_JWT_SECRET = "test-secret-test-secret-test-secret-0123456789";

const H = vi.hoisted(() => ({
  users: new Map<string, Record<string, unknown>>(),
  codes: new Map<string, { code_hash: string; expires_at: string; attempts: number; last_sent_at: number; sends_today: number }>(),
  mailOn: true,
  sent: [] as { to: string; subject: string; text: string; kind?: string; tenantId?: string | null }[],
}));

vi.mock("../mail", () => ({
  mailConfigured: () => H.mailOn,
  sendMail: async (m: { to: string; subject: string; text: string }) => { H.sent.push(m); return { ok: true, transport: "resend" }; },
}));

// Same contract as the 0059 RPCs: cooldown + daily cap on send, attempt cap on check.
vi.mock("../supabase", () => {
  const rpc = async (fn: string, a: Record<string, unknown>) => {
    const now = Date.parse(a.p_now as string);
    const row = H.codes.get(a.p_phone as string);
    if (fn === "otp_reserve_send") {
      if (row && now - row.last_sent_at < (a.p_cooldown_s as number) * 1000) return { data: [{ allowed: false, reason: "cooldown" }], error: null };
      if (row && row.sends_today >= (a.p_daily_cap as number)) return { data: [{ allowed: false, reason: "daily_cap" }], error: null };
      H.codes.set(a.p_phone as string, { code_hash: a.p_hash as string, expires_at: a.p_expires as string, attempts: 0, last_sent_at: now, sends_today: (row?.sends_today ?? 0) + 1 });
      return { data: [{ allowed: true, reason: "ok" }], error: null };
    }
    if (fn === "otp_claim_attempt") {
      if (!row || !row.code_hash) return { data: [{ ok: false, reason: "no_active_code" }], error: null };
      if (Date.parse(row.expires_at) < now) return { data: [{ ok: false, reason: "expired" }], error: null };
      if (row.attempts >= (a.p_max as number)) return { data: [{ ok: false, reason: "too_many_attempts" }], error: null };
      row.attempts++;
      return { data: [{ ok: true, out_hash: row.code_hash }], error: null };
    }
    throw new Error(`unexpected rpc ${fn}`);
  };
  const from = (table: string) => {
    const st: { op: string; payload?: Record<string, unknown>; filters: [string, unknown][] } = { op: "select", filters: [] };
    const match = (u: Record<string, unknown>) => st.filters.every(([c, v]) => u[c] === v);
    const b: Record<string, unknown> = {
      select() { return b; },
      update(p: Record<string, unknown>) { st.op = "update"; st.payload = p; return b; },
      eq(c: string, v: unknown) { st.filters.push([c, v]); return b; },
      maybeSingle() { return Promise.resolve({ data: [...H.users.values()].find(match) ?? null, error: null }); },
      then(res: (v: unknown) => unknown, rej: (e: unknown) => unknown) {
        if (table === "wa_otp_codes") { const r = H.codes.get(st.filters.find(([c]) => c === "phone")?.[1] as string); if (r) Object.assign(r, st.payload); }
        else for (const u of [...H.users.values()].filter(match)) Object.assign(u, st.payload);
        return Promise.resolve({ data: null, error: null }).then(res, rej);
      },
    };
    return b;
  };
  const fake = () => ({ from, rpc });
  return { db: fake, serviceDb: fake };
});

const { sendResetEmailCode, resetWithEmailCode, emailCodeKey, RESET_CODE_MINUTES } = await import("../passwordreset");
const { verifyPassword, hashPassword } = await import("../team");

const EMAIL = "owner@somebusiness.com";
const codeFrom = (text: string) => /^\s{4}(\d{6})$/m.exec(text)![1];
const later = (ms: number) => { vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(Date.now() + ms); };

beforeEach(() => {
  H.users.clear(); H.codes.clear(); H.sent.length = 0; H.mailOn = true;
  H.users.set("u1", { id: "u1", email: EMAIL, name: "Asha Rao", tenant_id: "t1", active: true, email_verified_at: "2026-10-28T09:10:00Z", token_version: 2, password_hash: hashPassword("old-password-123") });
});
afterEach(() => { vi.useRealTimers(); });

describe("who gets a code by email", () => {
  it("an active account with a confirmed email gets a 6-digit code, no link, filed under its business", async () => {
    expect(await sendResetEmailCode("  Owner@SomeBusiness.com ")).toBe(true);
    expect(H.sent).toHaveLength(1);
    const m = H.sent[0];
    expect(m.to).toBe(EMAIL);
    expect(m.kind).toBe("password_reset");
    expect(m.tenantId).toBe("t1");
    expect(m.text).toMatch(/^Hi Asha,/);
    expect(codeFrom(m.text)).toMatch(/^\d{6}$/);
    expect(m.subject).toBe(`${codeFrom(m.text)} is your password reset code`);
    expect(m.text).not.toMatch(/https?:\/\//);
    expect(m.text).toContain(`${RESET_CODE_MINUTES} minutes`);
  });
  it("only the hash is stored, under the email key", async () => {
    await sendResetEmailCode(EMAIL);
    const row = H.codes.get(emailCodeKey(EMAIL))!;
    expect(row.code_hash).toMatch(/^[0-9a-f]{64}$/);
    expect(row.code_hash).not.toContain(codeFrom(H.sent[0].text));
  });
  it("an UNconfirmed address gets nothing — a typo'd inbox must not be able to take the account", async () => {
    H.users.get("u1")!.email_verified_at = null;
    expect(await sendResetEmailCode(EMAIL)).toBe(false);
    expect(H.sent).toHaveLength(0);
  });
  it("a deactivated account, an unknown address, or mail switched off gets nothing", async () => {
    H.users.get("u1")!.active = false;
    expect(await sendResetEmailCode(EMAIL)).toBe(false);
    H.users.get("u1")!.active = true;
    expect(await sendResetEmailCode("nobody@else.com")).toBe(false);
    H.mailOn = false;
    expect(await sendResetEmailCode(EMAIL)).toBe(false);
    expect(H.sent).toHaveLength(0);
  });
  it("asking again straight away sends nothing (the same cooldown as WhatsApp codes)", async () => {
    expect(await sendResetEmailCode(EMAIL)).toBe(true);
    expect(await sendResetEmailCode(EMAIL)).toBe(false);
    expect(H.sent).toHaveLength(1);
  });
});

describe("typing the code with a new password", () => {
  it("sets the new password and moves the session version on (signing everyone else out)", async () => {
    await sendResetEmailCode(EMAIL);
    expect(await resetWithEmailCode(EMAIL, codeFrom(H.sent[0].text), "brand-new-password")).toEqual({ outcome: "ok", email: EMAIL });
    expect(verifyPassword("brand-new-password", H.users.get("u1")!.password_hash as string)).toBe(true);
    expect(H.users.get("u1")!.token_version).toBe(3);
  });
  it("a code works once", async () => {
    await sendResetEmailCode(EMAIL);
    const code = codeFrom(H.sent[0].text);
    expect((await resetWithEmailCode(EMAIL, code, "brand-new-password")).outcome).toBe("ok");
    expect((await resetWithEmailCode(EMAIL, code, "another-password-1")).outcome).toBe("bad-code");
  });
  it("a wrong code changes nothing, and five wrong guesses kill the code", async () => {
    await sendResetEmailCode(EMAIL);
    const code = codeFrom(H.sent[0].text);
    const wrong = code === "000000" ? "111111" : "000000";
    for (let i = 0; i < 5; i++) expect((await resetWithEmailCode(EMAIL, wrong, "brand-new-password")).outcome).toBe("bad-code");
    expect((await resetWithEmailCode(EMAIL, code, "brand-new-password")).outcome).toBe("bad-code");
    expect(verifyPassword("old-password-123", H.users.get("u1")!.password_hash as string)).toBe(true);
  });
  it(`expires after ${RESET_CODE_MINUTES} minutes`, async () => {
    await sendResetEmailCode(EMAIL);
    const code = codeFrom(H.sent[0].text);
    later((RESET_CODE_MINUTES + 1) * 60_000);
    expect((await resetWithEmailCode(EMAIL, code, "brand-new-password")).outcome).toBe("bad-code");
  });
  it("refuses a too-short password without spending the code", async () => {
    await sendResetEmailCode(EMAIL);
    const code = codeFrom(H.sent[0].text);
    expect((await resetWithEmailCode(EMAIL, code, "short")).outcome).toBe("weak-password");
    expect((await resetWithEmailCode(EMAIL, code, "brand-new-password")).outcome).toBe("ok");
  });
  it("a code for one address does nothing for another account", async () => {
    H.users.set("u2", { id: "u2", email: "other@biz.com", name: "B", tenant_id: "t2", active: true, email_verified_at: "2026-10-01T00:00:00Z", token_version: 0, password_hash: hashPassword("other-password-1") });
    await sendResetEmailCode(EMAIL);
    expect((await resetWithEmailCode("other@biz.com", codeFrom(H.sent[0].text), "brand-new-password")).outcome).toBe("bad-code");
  });
  it("refuses if the account was switched off after the code was sent", async () => {
    await sendResetEmailCode(EMAIL);
    H.users.get("u1")!.active = false;
    expect((await resetWithEmailCode(EMAIL, codeFrom(H.sent[0].text), "brand-new-password")).outcome).toBe("bad-code");
  });
});

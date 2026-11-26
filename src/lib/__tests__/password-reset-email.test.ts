// "Forgot password" for someone who never gave a WhatsApp recovery number:
// a single-use reset link to their CONFIRMED sign-in email (26 Nov 2026 —
// self-serve owners were told "a code is on its way" and nothing was sent).
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";

process.env.ADMIN_JWT_SECRET = "test-secret-test-secret-test-secret-0123456789";
process.env.NEXT_PUBLIC_SITE_URL = "https://app.mindbird.ai";

const H = vi.hoisted(() => ({
  users: new Map<string, Record<string, unknown>>(),
  mailOn: true,
  sent: [] as { to: string; text: string; kind?: string; tenantId?: string | null }[],
}));

vi.mock("../mail", () => ({
  mailConfigured: () => H.mailOn,
  sendMail: async (m: { to: string; text: string; kind?: string; tenantId?: string | null }) => { H.sent.push(m); return { ok: true, transport: "resend" }; },
}));

vi.mock("../supabase", () => {
  const builder = () => {
    const st: { op: string; payload?: Record<string, unknown>; filters: [string, unknown][] } = { op: "select", filters: [] };
    const match = (u: Record<string, unknown>) => st.filters.every(([c, v]) => (v === null ? u[c] == null : u[c] === v));
    const b: Record<string, unknown> = {
      select() { if (st.op !== "update") st.op = "select"; return b; },
      update(p: Record<string, unknown>) { st.op = "update"; st.payload = p; return b; },
      eq(c: string, v: unknown) { st.filters.push([c, v]); return b; },
      is(c: string, v: unknown) { st.filters.push([c, v]); return b; },
      maybeSingle() { return Promise.resolve({ data: [...H.users.values()].find(match) ?? null, error: null }); },
      then(res: (v: unknown) => unknown, rej: (e: unknown) => unknown) {
        const hit = [...H.users.values()].filter(match);
        if (st.op === "update") for (const u of hit) Object.assign(u, st.payload);
        return Promise.resolve({ data: hit.map(u => ({ id: u.id })), error: null }).then(res, rej);
      },
    };
    return b;
  };
  const fake = () => ({ from: () => builder() });
  return { db: fake, serviceDb: fake };
});

const { sendResetEmail, resetWithLink, createResetToken, RESET_LINK_MINUTES } = await import("../passwordreset");
const { createVerifyToken } = await import("../emailverify");
const { verifyPassword, hashPassword } = await import("../team");

const EMAIL = "owner@somebusiness.com";
const tokenFrom = (text: string) => decodeURIComponent(/\/login\?reset=([^\s]+)/.exec(text)![1]);

beforeEach(() => {
  H.users.clear(); H.sent.length = 0; H.mailOn = true;
  H.users.set("u1", { id: "u1", email: EMAIL, name: "Asha Rao", tenant_id: "t1", active: true, email_verified_at: "2026-10-28T09:10:00Z", token_version: 2, password_hash: hashPassword("old-password-123") });
});
afterEach(() => { vi.useRealTimers(); });

describe("who gets a reset link", () => {
  it("an active account with a confirmed email gets one link, to the sign-in page, filed under its business", async () => {
    expect(await sendResetEmail("  Owner@SomeBusiness.com ")).toBe(true);
    expect(H.sent).toHaveLength(1);
    expect(H.sent[0].to).toBe(EMAIL);
    expect(H.sent[0].kind).toBe("password_reset");
    expect(H.sent[0].tenantId).toBe("t1");
    expect(H.sent[0].text).toMatch(/^Hi Asha,/);
    expect(H.sent[0].text).toContain("https://app.mindbird.ai/login?reset=");
    expect(H.sent[0].text).toContain(`${RESET_LINK_MINUTES} minutes`);
  });
  it("an UNconfirmed address gets nothing — a typo'd inbox must not be able to take the account", async () => {
    H.users.get("u1")!.email_verified_at = null;
    expect(await sendResetEmail(EMAIL)).toBe(false);
    expect(H.sent).toHaveLength(0);
  });
  it("a deactivated account, an unknown address, or mail switched off gets nothing", async () => {
    H.users.get("u1")!.active = false;
    expect(await sendResetEmail(EMAIL)).toBe(false);
    H.users.get("u1")!.active = true;
    expect(await sendResetEmail("nobody@else.com")).toBe(false);
    H.mailOn = false;
    expect(await sendResetEmail(EMAIL)).toBe(false);
    expect(H.sent).toHaveLength(0);
  });
});

describe("using the link", () => {
  it("sets the new password and moves the session version on (signing everyone else out)", async () => {
    await sendResetEmail(EMAIL);
    const r = await resetWithLink(tokenFrom(H.sent[0].text), "brand-new-password");
    expect(r).toEqual({ outcome: "ok", email: EMAIL });
    expect(verifyPassword("brand-new-password", H.users.get("u1")!.password_hash as string)).toBe(true);
    expect(H.users.get("u1")!.token_version).toBe(3);
  });
  it("works once only", async () => {
    await sendResetEmail(EMAIL);
    const t = tokenFrom(H.sent[0].text);
    expect((await resetWithLink(t, "brand-new-password")).outcome).toBe("ok");
    expect((await resetWithLink(t, "another-password-1")).outcome).toBe("invalid");
  });
  it("dies when the password changes any other way", async () => {
    await sendResetEmail(EMAIL);
    H.users.get("u1")!.token_version = 3;
    expect((await resetWithLink(tokenFrom(H.sent[0].text), "brand-new-password")).outcome).toBe("invalid");
  });
  it(`expires after ${RESET_LINK_MINUTES} minutes`, async () => {
    await sendResetEmail(EMAIL);
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.now() + (RESET_LINK_MINUTES + 1) * 60_000);
    expect((await resetWithLink(tokenFrom(H.sent[0].text), "brand-new-password")).outcome).toBe("invalid");
  });
  it("refuses a too-short password without spending the link", async () => {
    await sendResetEmail(EMAIL);
    const t = tokenFrom(H.sent[0].text);
    expect((await resetWithLink(t, "short")).outcome).toBe("weak-password");
    expect((await resetWithLink(t, "brand-new-password")).outcome).toBe("ok");
  });
  it("refuses tokens that are not reset links: an email-confirmation link, a tampered one, garbage", async () => {
    expect((await resetWithLink(await createVerifyToken(EMAIL), "brand-new-password")).outcome).toBe("invalid");
    const good = await createResetToken(EMAIL, 2);
    expect((await resetWithLink(good.slice(0, -2) + "xx", "brand-new-password")).outcome).toBe("invalid");
    expect((await resetWithLink("not-a-token", "brand-new-password")).outcome).toBe("invalid");
    expect(verifyPassword("old-password-123", H.users.get("u1")!.password_hash as string)).toBe(true);
  });
  it("refuses if the address stopped being confirmed or the account was switched off after sending", async () => {
    await sendResetEmail(EMAIL);
    const t = tokenFrom(H.sent[0].text);
    H.users.get("u1")!.active = false;
    expect((await resetWithLink(t, "brand-new-password")).outcome).toBe("invalid");
  });
});

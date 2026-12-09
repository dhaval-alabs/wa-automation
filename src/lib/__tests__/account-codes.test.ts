// Codes that protect a Mindbird ACCOUNT — signup, the recovery number, forgot
// password — come from the platform's own number (9 Dec 2026).
//
// Before: they used the AnalytixLabs "PPC" number, looked up in the settings
// of whichever business was asking. Once every business was confined to its
// own settings (5 Dec), a MindBird.in user pressing "Send code" got
// 'OTP area "PPC" is not configured' — and signup / forgot-password codes for
// every business still went out under AnalytixLabs' name.
//
// After: one business sends them all, the owner's (OWNER_TENANT_ID), from its
// OTP number, else its default number, else its only number — never the
// AnalytixLabs env number. The code is checked in that same business.
import { describe, it, expect, vi, beforeEach } from "vitest";
import { readFileSync } from "node:fs";

const OWNER = "f9952b76-5985-4112-903c-d35531b63253";
const H = vi.hoisted(() => ({
  ctx: null as string | null,
  settings: {} as Record<string, unknown>,
  channels: [] as { id: string; kind: string; active: boolean; isDefault: boolean }[],
  issued: [] as { phone: string; channelId?: string; area?: string; tenant: string | null }[],
  verified: [] as { phone: string; tenant: string | null }[],
}));

vi.mock("../tenant", async orig => ({ ...(await orig<object>()), ownerTenantId: () => OWNER }));
vi.mock("../tenantcontext", () => ({
  withTenantIfEnabled: async <T,>(t: string, fn: () => Promise<T>) => { const was = H.ctx; H.ctx = t; try { return await fn(); } finally { H.ctx = was; } },
}));
vi.mock("../store", () => ({ getSetting: async (k: string, d: unknown) => (H.ctx === OWNER && k in H.settings ? H.settings[k] : d) }));
vi.mock("../channels", () => ({ listWhatsappChannelsStrict: async () => (H.ctx === OWNER ? H.channels : []) }));
vi.mock("../otp", () => ({
  OTP_CHANNEL_KEY: "otp_channel",
  issueOtp: async (phone: string, o: { channelId?: string; area?: string } = {}) => { H.issued.push({ phone, ...o, tenant: H.ctx }); return { success: true }; },
  verifyOtp: async (phone: string) => { H.verified.push({ phone, tenant: H.ctx }); return { valid: true }; },
}));

import { sendAccountCode, checkAccountCode } from "../accountcodes";

beforeEach(() => {
  H.ctx = "00000000-0000-0000-0000-000000000001"; // asked from inside AnalytixLabs
  H.settings = {}; H.issued = []; H.verified = [];
  H.channels = [{ id: "mb-num", kind: "whatsapp", active: true, isDefault: false }];
});

describe("which number sends an account code", () => {
  it("the owner business's OTP number when it has one, sent as the owner business", async () => {
    H.settings.otp_channel = "mb-otp";
    expect(await sendAccountCode("918368872108")).toEqual({ success: true });
    expect(H.issued).toEqual([{ phone: "918368872108", channelId: "mb-otp", tenant: OWNER }]);
  });
  it("else its default number", async () => {
    H.channels = [{ id: "a", kind: "whatsapp", active: true, isDefault: false }, { id: "b", kind: "whatsapp", active: true, isDefault: true }];
    await sendAccountCode("918368872108");
    expect(H.issued[0].channelId).toBe("b");
  });
  it("else its only number", async () => {
    await sendAccountCode("918368872108");
    expect(H.issued[0]).toMatchObject({ channelId: "mb-num", tenant: OWNER });
  });
  it("never an area lookup in the asking business's settings", async () => {
    await sendAccountCode("918368872108");
    expect(H.issued[0].area).toBeUndefined();
  });
  it("no number to send from: says so, and sends nothing (never the AnalytixLabs env number)", async () => {
    H.channels = [{ id: "off", kind: "whatsapp", active: false, isDefault: true }];
    const r = await sendAccountCode("918368872108");
    expect(r).toMatchObject({ status: 503, error: expect.stringMatching(/no WhatsApp number/i) });
    expect(H.issued).toEqual([]);
  });
  it("several numbers and none marked default: asks for one to be chosen rather than guess", async () => {
    H.channels = [{ id: "a", kind: "whatsapp", active: true, isDefault: false }, { id: "b", kind: "whatsapp", active: true, isDefault: false }];
    expect((await sendAccountCode("918368872108")).status).toBe(503);
    expect(H.issued).toEqual([]);
  });
  it("is checked in the same business it was sent from", async () => {
    await checkAccountCode("918368872108", "1234");
    expect(H.verified).toEqual([{ phone: "918368872108", tenant: OWNER }]);
  });
});

describe("every account code goes through it", () => {
  const src = (p: string) => readFileSync(`${process.cwd()}/${p}`, "utf8");
  it("recovery number, forgot password, signup: none sends or checks a code any other way", () => {
    for (const f of ["src/lib/recovery.ts", "src/lib/signup.ts", "src/app/api/signup/start/route.ts"]) {
      expect(src(f), f).not.toMatch(/\bissueOtp\(|\bverifyOtp\(/);
    }
    expect(src("src/lib/recovery.ts")).toMatch(/sendAccountCode\(/);
    expect(src("src/lib/recovery.ts")).toMatch(/checkAccountCode\(/);
    expect(src("src/lib/signup.ts")).toMatch(/checkAccountCode\(/);
    expect(src("src/app/api/signup/start/route.ts")).toMatch(/sendAccountCode\(/);
  });
  it("the business's own OTP API (its website's codes) is untouched", () => {
    expect(src("src/app/api/otp/send/route.ts")).toMatch(/issueOtp\(body\.phone, \{ area: body\.area, channelId: body\.channelId \}\)/);
  });
});

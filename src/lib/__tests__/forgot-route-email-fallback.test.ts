// The forgot-password route: WhatsApp first; an account with no recovery
// number gets the code by email; the answer on screen never says which.
import { describe, it, expect, beforeEach, vi } from "vitest";

const H = vi.hoisted(() => ({ via: "none" as "none" | "whatsapp", codes: [] as string[], emails: [] as string[] }));

vi.mock("@/lib/routescope", () => ({ scoped: <T,>(h: T) => h }));
vi.mock("@/lib/loginthrottle", () => ({ loginThrottle: async () => ({ allowed: true }), recordLoginFailure: async () => {} }));
vi.mock("@/lib/recovery", () => ({ sendResetCode: async (id: string) => { H.codes.push(id); return H.via; } }));
vi.mock("@/lib/passwordreset", () => ({ sendResetEmailCode: async (id: string) => { H.emails.push(id); return true; } }));

const { POST } = await import("../../app/api/admin/login/forgot/route");
const ask = async (identifier: string) => (await POST(new Request("https://x/api/admin/login/forgot", { method: "POST", body: JSON.stringify({ identifier }) }))).json();

beforeEach(() => { H.codes.length = 0; H.emails.length = 0; H.via = "none"; });

describe("forgot password picks the channel", () => {
  it("an account with a WhatsApp recovery number gets the code, and no email", async () => {
    H.via = "whatsapp";
    await ask("owner@biz.com");
    expect(H.codes).toEqual(["owner@biz.com"]);
    expect(H.emails).toEqual([]);
  });
  it("no recovery number: the code goes to the email that was typed", async () => {
    await ask("Owner@Biz.com");
    expect(H.emails).toEqual(["owner@biz.com"]);
  });
  it("a phone number with no recovery row gets nothing by email (there is no address to send to)", async () => {
    await ask("919876543210");
    expect(H.emails).toEqual([]);
  });
  it("the answer is the same whatever happened", async () => {
    H.via = "whatsapp";
    const a = await ask("owner@biz.com");
    H.via = "none";
    const b = await ask("nobody@nowhere.com");
    expect(a).toEqual(b);
    expect(a.message).toMatch(/code is on its way.*WhatsApp.*by email/);
    expect(a.message).not.toMatch(/link/);
  });
});

// Typing the code: one screen whichever way it came.
describe("the code + new password step", () => {
  it("tries the emailed code only when the account has no WhatsApp recovery number", async () => {
    vi.resetModules();
    const R = { wa: "no-account" as string, email: [] as string[] };
    vi.doMock("@/lib/routescope", () => ({ scoped: <T,>(h: T) => h }));
    vi.doMock("@/lib/team", () => ({ logActivity: () => {} }));
    vi.doMock("@/lib/recovery", () => ({ MIN_PASSWORD_LENGTH: 10, resetPassword: async () => R.wa, resolveAccount: async () => null }));
    vi.doMock("@/lib/passwordreset", () => ({ resetWithEmailCode: async (id: string) => { R.email.push(id); return { outcome: "ok", email: id.toLowerCase() }; } }));
    const { POST: VERIFY } = await import("../../app/api/admin/login/forgot/verify/route");
    const send = async (identifier: string) => (await VERIFY(new Request("https://x/api/admin/login/forgot/verify", { method: "POST", body: JSON.stringify({ identifier, code: "123456", password: "brand-new-password" }) }))).status;

    expect(await send("owner@biz.com")).toBe(200);
    expect(R.email).toEqual(["owner@biz.com"]);

    R.wa = "bad-code"; R.email.length = 0;          // has a number: a wrong WhatsApp code
    expect(await send("owner@biz.com")).toBe(400);
    expect(R.email).toEqual([]);

    R.wa = "no-account";                             // a phone number has no inbox
    expect(await send("919876543210")).toBe(400);
    expect(R.email).toEqual([]);
  });
});

// OTP is self-serve for every business (10 Dec 2026).
//
// A business creates an OTP key on the OTP screen and pastes one line into its
// own server settings, wherever it hosts. It never needs a setting on OUR
// server. Before this, /api/otp/send and /verify refused every caller with
// "OTP_API_SECRET unset" whenever the platform's own website secret was missing,
// so a business with a valid key of its own was locked out by a setting it
// can't see, and the OTP screen told it to set that env.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { readFileSync } from "node:fs";

const read = (p: string) => readFileSync(`${process.cwd()}/${p}`, "utf8");

vi.mock("@/lib/routescope", () => ({
  // Authentication itself is covered by integration-routes-auth / apikeys tests.
  keyScoped: (_scope: string, h: (...a: unknown[]) => unknown) => h,
}));
vi.mock("@/lib/otp", async orig => {
  const real = await orig<typeof import("@/lib/otp")>();
  return {
    ...real,
    issueOtp: async () => ({ success: true }),
    verifyOtp: async () => ({ valid: true }),
  };
});

const saved = { otp: process.env.OTP_API_SECRET, jwt: process.env.ADMIN_JWT_SECRET };
beforeEach(() => { delete process.env.OTP_API_SECRET; process.env.ADMIN_JWT_SECRET = "jwt-test-secret-jwt-test-secret-0123456789"; });
afterEach(() => { process.env.OTP_API_SECRET = saved.otp; process.env.ADMIN_JWT_SECRET = saved.jwt; });

const post = (body: unknown) => new Request("http://x/api/otp/send", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

describe("the hash pepper never depends on a business's settings", () => {
  it("uses the platform website secret when set, so codes already sent still verify", async () => {
    const { otpPepper } = await import("../otp");
    process.env.OTP_API_SECRET = "website-secret";
    expect(otpPepper()).toBe("website-secret");
  });
  it("without it, a value derived from the server's own sign-in secret (never that secret itself)", async () => {
    const { otpPepper } = await import("../otp");
    const p = otpPepper();
    expect(p).toMatch(/^[0-9a-f]{64}$/);
    expect(p).not.toContain(process.env.ADMIN_JWT_SECRET!);
    expect(otpPepper()).toBe(p);   // stable, or a code sent would never verify
  });
  it("empty only when the server has neither", async () => {
    const { otpPepper } = await import("../otp");
    delete process.env.ADMIN_JWT_SECRET;
    expect(otpPepper()).toBe("");
  });
});

describe("a business's own key works without the platform secret", () => {
  it("send and verify go through", async () => {
    const send = (await import("../../app/api/otp/send/route")).POST as (r: Request) => Promise<Response>;
    const verify = (await import("../../app/api/otp/verify/route")).POST as (r: Request) => Promise<Response>;
    const s = await send(post({ phone: "919800000001" }));
    expect(s.status).toBe(200);
    expect((await s.json()).success).toBe(true);
    const v = await verify(post({ phone: "919800000001", code: "1234" }));
    expect(v.status).toBe(200);
  });
  it("a server with no secret at all refuses in plain words, never an env name", async () => {
    delete process.env.ADMIN_JWT_SECRET;
    const send = (await import("../../app/api/otp/send/route")).POST as (r: Request) => Promise<Response>;
    const r = await send(post({ phone: "919800000001" }));
    expect(r.status).toBe(503);
    expect(JSON.stringify(await r.json())).not.toMatch(/OTP_API_SECRET|env/i);
  });
});

describe("the OTP screen", () => {
  const page = read("src/app/admin/page.tsx");
  const card = page.slice(page.indexOf("// ── OTP service"), page.indexOf("// ── WhatsApp business profile editor"));
  it("never asks a business for a server setting", () => {
    expect(card).not.toContain("OTP_API_SECRET missing");
    expect(card).not.toMatch(/disabled=\{[^}]*secretSet/);
  });
  it("creates the business's own OTP key, shown once as one line to paste", () => {
    expect(card).toContain("Create OTP key");
    expect(card).toContain('scopes: ["otp"]');
    expect(card).toContain('const OTP_KEY_ENV = "MINDBIRD_OTP_KEY";');
    expect(card).toContain("{`${OTP_KEY_ENV}=${otpKey}`}");
  });
  it("its code uses that key, not the shared secret", () => {
    expect(card).toContain("Authorization: Bearer");
    expect(card).not.toContain("x-otp-secret");
  });
});

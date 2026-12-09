// Backend audit, 9 Dec 2026 (WABA-002, WABA-016).
//
// Public signup sends a real WhatsApp code. Its IP throttle counted only
// FAILED sends, so one address could walk a list of numbers and send a code to
// each, at our cost and to people who never asked. And "that email already has
// an account" could be asked about any address, as often as wanted.
//
// Now every code sent and every taken-email answer counts against the address,
// there is a ceiling on codes per hour across all addresses, and the throttle
// refuses when it cannot read its own table instead of waving everyone through.
import { describe, it, expect, vi, beforeEach } from "vitest";

const h = vi.hoisted(() => ({
  recorded: [] as string[],
  throttleAllowed: true,
  globalRecent: 0,
  taken: false,
  sends: 0,
  failClosedAsked: [] as unknown[],
}));

vi.mock("@/lib/loginthrottle", () => ({
  loginThrottle: async (_k: string, opts?: unknown) => { h.failClosedAsked.push(opts); return { allowed: h.throttleAllowed, retryAfterSec: 60 }; },
  recordLoginFailure: async (k: string) => { h.recorded.push(k); },
  recentAttempts: async () => h.globalRecent,
}));
vi.mock("@/lib/accountcodes", () => ({ sendAccountCode: async () => { h.sends++; return {}; } }));
vi.mock("@/lib/signup", () => ({
  signupOpen: () => true,
  validate: () => null,
  emailTaken: async () => h.taken,
  SignupError: class extends Error { status = 400; },
}));
vi.mock("@/lib/tenantcontext", () => ({ otherBusinessesAllowed: () => true, BUSINESS_UNAVAILABLE_MESSAGE: "no" }));
vi.mock("@/lib/otp", () => ({ OTP_EXPIRY_MINUTES: 10 }));

const { POST } = await import("@/app/api/signup/start/route");

const req = () => new Request("https://app.example/api/signup/start", {
  method: "POST",
  headers: { "content-type": "application/json", "x-forwarded-for": "203.0.113.7" },
  body: JSON.stringify({ name: "A", email: "a@b.co", password: "longenough1", phone: "919800000001", business: "X" }),
});

beforeEach(() => {
  h.recorded = []; h.throttleAllowed = true; h.globalRecent = 0; h.taken = false; h.sends = 0; h.failClosedAsked = [];
});

describe("every code sent counts against the address (WABA-002)", () => {
  it("a successful send is recorded, not just a failed one", async () => {
    const res = await POST(req());
    expect(res.status).toBe(200);
    expect(h.sends).toBe(1);
    expect(h.recorded).toEqual(["signup:203.0.113.7"]);
  });

  it("an address over its limit gets no code", async () => {
    h.throttleAllowed = false;
    const res = await POST(req());
    expect(res.status).toBe(429);
    expect(h.sends).toBe(0);
  });

  it("a ceiling across all addresses stops a spread-out run", async () => {
    h.globalRecent = 10_000;
    const res = await POST(req());
    expect(res.status).toBe(429);
    expect(h.sends).toBe(0);
  });

  it("the throttle is asked to fail closed", async () => {
    await POST(req());
    expect(h.failClosedAsked[0]).toEqual({ failClosed: true });
  });
});

describe("asking whether an email has an account costs an attempt (WABA-016)", () => {
  it("a taken-email answer is recorded against the address", async () => {
    h.taken = true;
    const res = await POST(req());
    expect(res.status).toBe(409);
    expect(h.recorded).toEqual(["signup:203.0.113.7"]);
  });
});

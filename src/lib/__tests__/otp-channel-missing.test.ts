// An OTP channel that no longer exists.
//
// Found 16 Oct from a live signup failure: a UAE number got
// "(#132001) Template name does not exist in the translation" and the
// natural reading was that international numbers were blocked. They are not
// — there is no country logic anywhere in this path. The real cause:
//
//   otp_channel was set to 7387e900-cd8c-4532-a9fe-10803575d35a
//   that channel is no longer in wa_channels
//   credsFor() returns undefined for an id it cannot find
//   sendAuthTemplate(…, undefined) falls back to the ENV credentials
//   the env WABA has no login_otp template
//   Meta answers 132001
//
// Templates are WABA-scoped, so "the template is missing" and "we are
// sending from the wrong number" are the same sentence. Every signup was
// failing, for every country, and the error named the template rather than
// the number — which is why it read as a translation problem.
//
// A CONFIGURED channel that cannot be resolved is a misconfiguration, not a
// reason to quietly use a different number.
import { describe, it, expect, vi, beforeEach } from "vitest";

const h = vi.hoisted(() => ({
  settings: {} as Record<string, unknown>,
  resolves: null as object | null,
  sentWith: undefined as unknown,
  sendResult: { id: "wamid.1" } as { id?: string; error?: string },
  rpcCalls: [] as string[],
}));

vi.mock("../store", () => ({
  getSetting: async (k: string, fallback: unknown) => (k in h.settings ? h.settings[k] : fallback),
  setSetting: async () => undefined,
}));
vi.mock("../channels", () => ({ credsFor: async () => h.resolves ?? undefined }));
vi.mock("../whatsapp", () => ({
  sendAuthTemplate: async (_p: string, _t: string, _l: string, _c: string, channel: unknown) => {
    h.sentWith = channel; return h.sendResult;
  },
}));
vi.mock("../supabase", () => ({
  db: () => ({ rpc: async (name: string) => { h.rpcCalls.push(name); return { data: [{ allowed: true }], error: null }; } }),
}));

const { issueOtp } = await import("../otp");

beforeEach(() => {
  h.settings = {}; h.resolves = null; h.sentWith = undefined;
  h.sendResult = { id: "wamid.1" }; h.rpcCalls = [];
});

describe("a configured OTP channel that cannot be resolved", () => {
  it("refuses, rather than silently sending from the env number", async () => {
    h.settings = { otp_channel: "7387e900-cd8c-4532-a9fe-10803575d35a" };
    const r = await issueOtp("971557435407");
    expect(r.error, "it fell through to the env credentials").toBeTruthy();
    expect(r.error).toMatch(/number|channel/i);
    expect(h.sentWith, "nothing should have been sent").toBeUndefined();
  });

  it("names the setting, so somebody can fix it without reading the code", async () => {
    h.settings = { otp_channel: "7387e900-cd8c-4532-a9fe-10803575d35a" };
    const r = await issueOtp("919876543210");
    expect(String(r.error)).toMatch(/7387e900|OTP/i);
  });

  it("fails the same way for an Indian number — this was never about the country", async () => {
    h.settings = { otp_channel: "dead-channel" };
    const india = await issueOtp("919876543210");
    const uae = await issueOtp("971557435407");
    expect(india.error).toBe(uae.error);
  });
});

describe("when nothing is configured", () => {
  it("still uses the env number, which is what an unset setting means", async () => {
    h.settings = {};
    const r = await issueOtp("971557435407");
    expect(r.error).toBeUndefined();
    expect(h.sentWith).toBeUndefined();   // env path
  });
});

describe("when the channel resolves", () => {
  it("sends on it", async () => {
    h.settings = { otp_channel: "a62f5326-fc42-4158-98ec-993ffd1f381b" };
    h.resolves = { token: "t", phoneNumberId: "1" };
    const r = await issueOtp("971557435407");
    expect(r.error).toBeUndefined();
    expect(h.sentWith).toEqual({ token: "t", phoneNumberId: "1" });
  });
});

// QA, 19 Oct — the guard sat AFTER otp_reserve_send, so every refusal spent
// one of the ten daily sends and armed the cooldown with an unsendable code.
describe("a refusal costs the caller nothing", () => {
  it("does not reserve a send slot when the channel is dead", async () => {
    h.settings = { otp_channel: "ch-dead" };
    await issueOtp("971557435407");
    expect(h.rpcCalls, "the refusal burned a daily-cap slot").toEqual([]);
  });

  it("still reserves for a channel that resolves", async () => {
    h.settings = { otp_channel: "ch-live" };
    h.resolves = { token: "t", phoneNumberId: "1" };
    await issueOtp("971557435407");
    expect(h.rpcCalls).toContain("otp_reserve_send");
  });
});

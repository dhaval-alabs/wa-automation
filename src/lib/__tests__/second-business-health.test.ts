// Business B's health checks never include the company's env number.
//
// The env number (META_WA_*) has no wa_channels row, so it is added to the
// checks by hand — and only when the company is in scope. B, with no number of
// its own, must see neither the number nor the company's WABA, and the check
// must never be run against Meta on B's behalf with the company's token.
// See second-business-isolation.test.ts for the rest of the B suite.
import { describe, it, expect, vi, beforeEach } from "vitest";

const COMPANY = "00000000-0000-0000-0000-000000000001";
const B = "bbbbbbbb-0000-4000-8000-00000000000b";
const ENV_PHONE = "1112638421941235";
const ENV_WABA = "222333444";
const ENV_TOKEN = "EAA-company-env-token-sentinel";

const h = vi.hoisted(() => ({ calls: [] as { url: string; auth: string }[] }));

vi.mock("../channels", () => ({ listChannels: async () => [] }));
vi.mock("../store", () => ({ getSetting: async (_k: string, d: unknown) => d, setSetting: async () => {} }));
vi.mock("../platformsettings", () => ({ getPlatformSetting: async (_k: string, d: unknown) => d, setPlatformSetting: async () => {} }));
vi.mock("../leadsquared", () => ({
  crmSyncStats: async () => ({ pending: 0, dead: 0, broken: "" }),
  lsqHealthCheck: async () => ({ ok: true, detail: "fine" }),
  lsqConfigured: () => true,
  lsqPaused: async () => false,
}));
vi.mock("../whatsapp", () => ({ sendText: async () => {}, getBusinessProfile: async () => ({}) }));
vi.mock("../profileguard", () => ({ verifyProfile: async () => ({ adopted: true, changes: [] }), describe: () => "" }));
vi.mock("../sendgap", () => ({ compareSends: async () => ({ alert: false }), describeGap: () => "" }));
vi.mock("../templateguard", () => ({ templateNames: () => [], verifyTemplates: async () => ({ adopted: true, added: [] }), describeTemplates: () => "" }));

beforeEach(() => {
  h.calls.length = 0;
  vi.stubGlobal("fetch", vi.fn(async (url: string | URL, init?: RequestInit) => {
    h.calls.push({ url: String(url), auth: String((init?.headers as Record<string, string> | undefined)?.Authorization ?? "") });
    return new Response(JSON.stringify({ status: "CONNECTED", quality_rating: "GREEN", data: [] }), { status: 200 });
  }));
  process.env.META_WA_PHONE_NUMBER_ID = ENV_PHONE;
  process.env.META_WA_WABA_ID = ENV_WABA;
  process.env.META_WA_ACCESS_TOKEN = ENV_TOKEN;
  vi.resetModules();
});

describe("B's health checks and the company's env number", () => {
  it("B (no number of its own) gets no env-number check and no Meta call with the company's token", async () => {
    const { runHealthChecks } = await import("../health");
    const checks = await runHealthChecks(B, { force: true });
    const text = JSON.stringify(checks);
    for (const s of [ENV_PHONE, ENV_WABA, ENV_TOKEN, "Primary (env)", "env_number_unlisted"]) expect(text).not.toContain(s);
    expect(checks.every(c => c.tenantId === B)).toBe(true);
    expect(h.calls.filter(c => c.url.includes(ENV_PHONE) || c.url.includes(ENV_WABA) || c.auth.includes(ENV_TOKEN))).toEqual([]);
  });

  it("control: the company's own checks DO include its env number", async () => {
    const { runHealthChecks } = await import("../health");
    const checks = await runHealthChecks(COMPANY, { force: true });
    expect(JSON.stringify(checks)).toContain("env_number_unlisted");
    expect(h.calls.some(c => c.url.includes(ENV_PHONE))).toBe(true);
  });
});

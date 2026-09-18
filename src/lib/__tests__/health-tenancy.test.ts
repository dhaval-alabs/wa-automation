// Tenant scoping of the health checks.
//
// runHealthChecks used to walk every channel with no notion of whose numbers
// they were. Once Mindbird has customers that is a leak: one business's admin
// would see another's phone numbers, WABA ids and token failures in their own
// Settings card.
//
// The asymmetry to watch is that BOTH failure directions are silent. Returning
// too much leaks; returning too little blanks somebody's health card and tells
// them everything is fine. So every isolation assertion here is paired with a
// positive control — a test that returns nothing at all would otherwise pass
// the leak check perfectly.
import { describe, it, expect, vi, beforeEach } from "vitest";

const COMPANY = "00000000-0000-0000-0000-000000000001";
const CUSTOMER = "22222222-2222-2222-2222-222222222222";

const h = vi.hoisted(() => ({ channels: [] as Record<string, unknown>[] }));

vi.mock("../channels", () => ({ listChannels: async () => h.channels }));
// Every Graph call answers instantly and identically. These tests are about
// which numbers get checked, not what Meta says about them.
vi.mock("../store", () => ({
  getSetting: async (_k: string, d: unknown) => d,
  setSetting: async () => {},
}));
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

function channel(tenantId: string, name: string, phoneId: string, wabaId: string) {
  return { id: `ch-${phoneId}`, kind: "whatsapp", active: true, name, phoneId, wabaId, token: "tok", appId: "app", tenantId };
}

beforeEach(() => {
  vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ status: "CONNECTED", quality_rating: "GREEN", data: [] }), { status: 200 })));
  process.env.META_WA_PHONE_NUMBER_ID = "";
  h.channels = [
    channel(COMPANY, "Alabs Primary", "1111", "waba-a"),
    channel(CUSTOMER, "Customer Line", "2222", "waba-b"),
  ];
  vi.resetModules();
});

const PLATFORM_KEYS = ["cron", "inbound", "lsq", "crmsync"];

describe("tenant scoping", () => {
  it("a tenant-scoped call returns only that tenant's checks", async () => {
    const { runHealthChecks } = await import("../health");
    const checks = await runHealthChecks(CUSTOMER);

    // Positive control FIRST: if this is empty the isolation assertion below is
    // vacuous, and the test would pass while the feature was entirely broken.
    expect(checks.length).toBeGreaterThan(0);
    expect(checks.every(c => c.tenantId === CUSTOMER)).toBe(true);
    // And the other tenant's number is nowhere in the payload — not in a key,
    // not in a label, not in a detail string.
    expect(JSON.stringify(checks)).not.toContain("1111");
    expect(JSON.stringify(checks)).not.toContain("Alabs Primary");
  });

  it("the customer's own number IS checked — the control for the above", async () => {
    const { runHealthChecks } = await import("../health");
    const checks = await runHealthChecks(CUSTOMER);
    expect(JSON.stringify(checks)).toContain("2222");
    expect(JSON.stringify(checks)).toContain("Customer Line");
  });

  it("an unscoped call returns every tenant, each correctly attributed", async () => {
    const { runHealthChecks } = await import("../health");
    const checks = await runHealthChecks();
    const tenants = new Set(checks.map(c => c.tenantId));
    expect(tenants).toEqual(new Set([COMPANY, CUSTOMER]));
    expect(JSON.stringify(checks)).toContain("1111");
    expect(JSON.stringify(checks)).toContain("2222");
  });

  it("every check carries a tenant — none is left blank", async () => {
    const { runHealthChecks } = await import("../health");
    const checks = await runHealthChecks();
    expect(checks.filter(c => !c.tenantId).map(c => c.key)).toEqual([]);
  });
});

describe("platform-level checks", () => {
  it("are withheld from a customer, who cannot act on them", async () => {
    const { runHealthChecks } = await import("../health");
    const keys = (await runHealthChecks(CUSTOMER)).map(c => c.key);
    for (const k of PLATFORM_KEYS) expect(keys, `${k} must not reach a customer`).not.toContain(k);
  });

  it("still reach the company, which operates the platform", async () => {
    // This is the no-regression assertion. The Settings card is now
    // tenant-scoped, and if platform checks were owner-only the company's own
    // admins would silently lose cron, inbound, LSQ and the CRM queue.
    const { runHealthChecks } = await import("../health");
    const keys = (await runHealthChecks(COMPANY)).map(c => c.key);
    for (const k of PLATFORM_KEYS) expect(keys, `${k} must still reach the company`).toContain(k);
  });

  it("reach an unscoped owner call too", async () => {
    const { runHealthChecks } = await import("../health");
    const keys = (await runHealthChecks()).map(c => c.key);
    for (const k of PLATFORM_KEYS) expect(keys).toContain(k);
  });

  it("are attributed to the company, not left tenant-less", async () => {
    const { runHealthChecks } = await import("../health");
    const checks = await runHealthChecks();
    for (const k of PLATFORM_KEYS) {
      const c = checks.find(x => x.key === k);
      expect(c?.tenantId, k).toBe(COMPANY);
    }
  });
});

describe("the env primary number", () => {
  it("is attributed to the company when no channel row covers it", async () => {
    process.env.META_WA_PHONE_NUMBER_ID = "9999";
    process.env.META_WA_WABA_ID = "waba-env";
    process.env.META_WA_ACCESS_TOKEN = "tok";
    const { runHealthChecks } = await import("../health");
    const checks = await runHealthChecks();
    const env = checks.filter(c => c.label.includes("Primary (env)"));
    expect(env.length).toBeGreaterThan(0);
    expect(env.every(c => c.tenantId === COMPANY)).toBe(true);
  });

  it("is withheld from a customer's scope", async () => {
    process.env.META_WA_PHONE_NUMBER_ID = "9999";
    process.env.META_WA_WABA_ID = "waba-env";
    process.env.META_WA_ACCESS_TOKEN = "tok";
    const { runHealthChecks } = await import("../health");
    const checks = await runHealthChecks(CUSTOMER);
    expect(JSON.stringify(checks)).not.toContain("9999");
  });

  it("is not re-added when the channel covering it belongs to someone else", async () => {
    // "Is this number already covered by a channel row" is a fact about the
    // database, not about who is asking. Testing the FILTERED list would
    // resurrect the env target — with the company's env token — inside a
    // customer's scope.
    process.env.META_WA_PHONE_NUMBER_ID = "2222";   // the customer's number
    process.env.META_WA_WABA_ID = "waba-env";
    process.env.META_WA_ACCESS_TOKEN = "tok";
    const { runHealthChecks } = await import("../health");
    const checks = await runHealthChecks(COMPANY);
    expect(checks.filter(c => c.label.includes("Primary (env)"))).toEqual([]);
  });
});

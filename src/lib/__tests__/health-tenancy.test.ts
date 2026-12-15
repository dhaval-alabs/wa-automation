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
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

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
vi.mock("../platformsettings", () => ({
  getPlatformSetting: async (_k: string, d: unknown) => d,
  setPlatformSetting: async () => {},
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

// 9 Dec 2026: the platform owner moved into their own business (MindBird.in,
// OWNER_TENANT_ID) and Analytix Labs became a customer. The platform's checks
// stayed with "the company", so on 15 Dec Analytix Labs' admins were shown
// Mindbird's legal pages, cron and signup rows on their own health card, and
// the owner's own card had none of them. The platform's checks follow the
// owner; what is Analytix Labs' own (its env number, its LeadSquared and CRM
// queue, its inbound heartbeat) stays with Analytix Labs.
describe("once the owner works in their own business", () => {
  const OWNER = "33333333-3333-3333-3333-333333333333";
  const PLATFORM_ONLY = ["cron", "meta_app_usage", "legal-identity"];
  const COMPANY_OWN = ["inbound", "lsq", "crmsync"];
  const LEGAL = ["NEXT_PUBLIC_LEGAL_ENTITY", "NEXT_PUBLIC_LEGAL_ADDRESS", "LEGAL_CONTACT_EMAIL", "LEGAL_GRIEVANCE_OFFICER", "PUBLIC_CONTACT_EMAIL"];
  const saved: Record<string, string | undefined> = {};
  beforeEach(() => {
    for (const k of LEGAL) { saved[k] = process.env[k]; delete process.env[k]; }
    process.env.OWNER_TENANT_ID = OWNER;
    h.channels.push(channel(OWNER, "Mindbird Line", "3333", "waba-c"));
  });
  afterEach(() => {
    delete process.env.OWNER_TENANT_ID;
    for (const k of LEGAL) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; }
  });

  it("Analytix Labs no longer gets the platform's checks", async () => {
    const { runHealthChecks } = await import("../health");
    const checks = await runHealthChecks(COMPANY);
    const keys = checks.map(c => c.key);
    // Control: its own number and its own CRM checks are still there.
    expect(JSON.stringify(checks)).toContain("1111");
    for (const k of COMPANY_OWN) expect(keys, `${k} is Analytix Labs' own`).toContain(k);
    for (const k of PLATFORM_ONLY) expect(keys, `${k} must not reach Analytix Labs`).not.toContain(k);
  });

  it("the owner's business gets them — and not Analytix Labs' own", async () => {
    const { runHealthChecks } = await import("../health");
    const checks = await runHealthChecks(OWNER);
    const keys = checks.map(c => c.key);
    expect(JSON.stringify(checks)).toContain("3333");
    for (const k of PLATFORM_ONLY) expect(keys, `${k} must reach the owner`).toContain(k);
    for (const k of COMPANY_OWN) expect(keys, `${k} is not the owner's`).not.toContain(k);
    expect(JSON.stringify(checks)).not.toContain("1111");
  });

  it("every check in a scoped answer belongs to that business", async () => {
    const { runHealthChecks } = await import("../health");
    for (const scope of [COMPANY, OWNER, CUSTOMER]) {
      const checks = await runHealthChecks(scope);
      expect(checks.length, scope).toBeGreaterThan(0);
      expect(checks.filter(c => c.tenantId !== scope).map(c => c.key), scope).toEqual([]);
    }
  });

  it("the unscoped owner board still has everything, filed under the right business", async () => {
    const { runHealthChecks } = await import("../health");
    const checks = await runHealthChecks();
    for (const k of PLATFORM_ONLY) expect(checks.find(c => c.key === k)?.tenantId, k).toBe(OWNER);
    for (const k of COMPANY_OWN) expect(checks.find(c => c.key === k)?.tenantId, k).toBe(COMPANY);
  });

  it("the env number stays with Analytix Labs", async () => {
    process.env.META_WA_PHONE_NUMBER_ID = "9999";
    process.env.META_WA_WABA_ID = "waba-env";
    process.env.META_WA_ACCESS_TOKEN = "tok";
    const { runHealthChecks } = await import("../health");
    expect(JSON.stringify(await runHealthChecks(COMPANY))).toContain("9999");
    expect(JSON.stringify(await runHealthChecks(OWNER))).not.toContain("9999");
  });
});

// The Graph error an admin actually sees.
//
// Six of the eleven failing checks on 21 Sep read "Unsupported get request.
// Object with ID … does not exist, cannot be loaded due to missing
// permissions, or does not support this operation" — Meta's verbatim text,
// which tells an admin nothing they can do. It is the same message whether the
// id is wrong or the asset is simply not assigned to the token's system user,
// because Meta deliberately will not let you tell those apart.
describe("explaining a Graph failure", () => {
  it("turns code 100 into something an admin can act on", async () => {
    const { runHealthChecks } = await import("../health");
    expect(typeof runHealthChecks).toBe("function");
    const src = (await import("fs")).readFileSync(
      (await import("path")).join(__dirname, "../health.ts"), "utf8");
    // Names both causes and both places to look.
    expect(src).toMatch(/either the id is wrong, or this \$\{kind\} is not assigned/);
    expect(src).toMatch(/WhatsApp Manager/);
    expect(src).toMatch(/Business Settings → Users → System users → Assign assets/);
  });

  it("still calls a dead token dead, which is a different fix entirely", () => {
    const src = require("fs").readFileSync(require("path").join(__dirname, "../health.ts"), "utf8");
    expect(src).toMatch(/err\?\.code === 190 \|\| status === 401/);
    expect(src).toMatch(/ACCESS TOKEN DEAD/);
  });

  it("does not claim to know which of the two causes it is", () => {
    // Meta returns the same error for both, so asserting one would be a guess
    // presented as a diagnosis.
    const src = require("fs").readFileSync(require("path").join(__dirname, "../health.ts"), "utf8");
    expect(src).toMatch(/It does that on purpose/);
  });
});

// The allowlist the "UNRECOGNISED APP" check tells you to edit.
describe("the allowed-app-ids setting is reachable from the UI", () => {
  it("is written by the health route, not only read by health.ts", () => {
    // It was read and never written: the check said "add the id to Settings →
    // allowed app ids" and there was no such screen, so the only way to
    // acknowledge an app you own was to edit the database by hand. An
    // instruction that cannot be followed teaches people to ignore the check —
    // and this is the check that would surface a WABA hijack.
    const { readFileSync } = require("fs");
    const { join } = require("path");
    const route = readFileSync(join(__dirname, "../../app/api/admin/health/route.ts"), "utf8");
    expect(route).toMatch(/setSetting\("waba_allowed_app_ids"/);
    expect(route).toMatch(/getSetting<string\[\]>\("waba_allowed_app_ids"/);
    const page = readFileSync(join(__dirname, "../../app/admin/page.tsx"), "utf8");
    expect(page).toMatch(/Allowed app ids/);
    expect(page).toMatch(/saveAllowedApps/);
  });

  it("the warning names the box the way the screen labels it", () => {
    // "Settings → allowed app ids" named a place nobody could find: the box is
    // on the System health card, under a collapsed line (15 Dec 2026).
    const { readFileSync } = require("fs");
    const { join } = require("path");
    const health = readFileSync(join(__dirname, "../health.ts"), "utf8");
    const page = readFileSync(join(__dirname, "../../app/admin/page.tsx"), "utf8");
    expect(health).not.toMatch(/Settings → allowed app ids/);
    expect(health).toMatch(/under "Allowed apps" at the bottom of Settings → System health/);
    expect(page).toMatch(/canSetAlertPhone \? "Allowed apps and alert number" : "Allowed apps"/);
  });

  it("the platform alert number box is shown only to the owner", () => {
    const page = require("fs").readFileSync(require("path").join(__dirname, "../../app/admin/page.tsx"), "utf8");
    expect(page).toMatch(/setCanSetAlertPhone\(d\.canSetAlertPhone === true\)/);
    expect(page).toMatch(/\{canSetAlertPhone && \(\s*<>\s*<div className="flex items-center gap-2 flex-wrap">\s*<span[^>]*>Alert WhatsApp/);
  });

  it("rejects anything that is not a Meta app id", () => {
    // A malformed entry would never match a real app, so the warning would stay
    // up with no explanation — worse than refusing the input.
    const route = require("fs").readFileSync(
      require("path").join(__dirname, "../../app/api/admin/health/route.ts"), "utf8");
    expect(route).toContain("^\\d{6,25}$");   // numeric-only, 6-25 digits
    expect(route).toMatch(/Not Meta app ids/);
  });
});

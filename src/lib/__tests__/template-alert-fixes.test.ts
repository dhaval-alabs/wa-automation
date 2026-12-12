// The "message templates" health check (12 Dec).
//
// MindBird's System health showed one FAILING row reading "Something went wrong
// on our side." The real alert was "1 TEMPLATE THIS PORTAL DID NOT CREATE —
// login_otp": the template guard, the earliest warning of a WhatsApp account
// hijack, hidden by the plain-words filter because a template name has
// underscores. And login_otp was ours (created for sign-in codes), so the alert
// was a false alarm that nothing on screen could clear.
//
// Behind it, the company's saved template lists held 3 of its ~19 WhatsApp
// accounts: every number's check read, changed and wrote back ONE shared
// record at the same time, the last write won, and the rest re-recorded every
// hour, so for most numbers the guard could never fire at all.
import { describe, it, expect, vi, beforeEach } from "vitest";
import { readFileSync } from "fs";
import { join } from "path";

const COMPANY = "00000000-0000-0000-0000-000000000001";
const CUSTOMER = "22222222-2222-2222-2222-222222222222";

const h = vi.hoisted(() => ({
  settings: {} as Record<string, unknown>,
  channels: [] as Record<string, unknown>[],
  live: {} as Record<string, string[]>,
  graphCalls: [] as string[],
}));

// A store as slow as the real one: a read and the write after it are separate
// round trips, which is what lets parallel checks overwrite each other.
const tick = () => new Promise(r => setTimeout(r, 1));
vi.mock("../store", () => ({
  getSetting: async (k: string, d: unknown) => { await tick(); return k in h.settings ? structuredClone(h.settings[k]) : d; },
  setSetting: async (k: string, v: unknown) => { await tick(); h.settings[k] = structuredClone(v); },
}));
vi.mock("../platformsettings", () => ({ getPlatformSetting: async (_k: string, d: unknown) => d, setPlatformSetting: async () => {} }));
vi.mock("../channels", () => ({ listChannels: async () => h.channels }));
vi.mock("../leadsquared", () => ({
  crmSyncStats: async () => ({ pending: 0, dead: 0, broken: "" }),
  lsqHealthCheck: async () => ({ ok: true, detail: "fine" }), lsqConfigured: () => true, lsqPaused: async () => false,
}));
vi.mock("../whatsapp", () => ({ sendText: async () => {}, getBusinessProfile: async () => ({}) }));

const OURS = ["hello_world", "webinar_update"];
const PHISH = ["confirm_v2_en_er7642_h4zasz_com_1"];

beforeEach(() => {
  h.settings = {};
  h.live = {};
  h.graphCalls = [];
  h.channels = [];
  process.env.META_WA_WABA_ID = "900000000001";
  process.env.META_WA_ACCESS_TOKEN = "env-token";
  vi.stubGlobal("fetch", vi.fn(async (url: string) => {
    h.graphCalls.push(String(url));
    const waba = /\/(\d+)\/message_templates/.exec(String(url))?.[1] ?? "";
    return new Response(JSON.stringify({ data: (h.live[waba] ?? []).map(name => ({ name })) }), { status: 200 });
  }));
  vi.resetModules();
});

describe("parallel checks no longer overwrite each other's template lists", () => {
  const WABAS = ["100000000001", "100000000002", "100000000003", "100000000004", "100000000005", "100000000006"];

  it("every account's list survives a parallel first run, so the second run compares instead of re-recording", async () => {
    const { verifyTemplates } = await import("../templateguard");
    await Promise.all(WABAS.map(w => verifyTemplates(w, OURS)));
    const second = await Promise.all(WABAS.map(w => verifyTemplates(w, OURS)));
    expect(second.map(v => v.adopted)).toEqual(WABAS.map(() => false));
  });

  it("so a new template on any one of them is caught", async () => {
    const { verifyTemplates } = await import("../templateguard");
    await Promise.all(WABAS.map(w => verifyTemplates(w, OURS)));
    const v = await verifyTemplates(WABAS[4], [...OURS, ...PHISH]);
    expect(v).toEqual({ adopted: false, added: PHISH });
  });

  it("a list saved the old way (one shared record) is still honoured", async () => {
    h.settings.waba_template_baseline = { "100000000009": OURS };
    const { verifyTemplates } = await import("../templateguard");
    expect(await verifyTemplates("100000000009", [...OURS, ...PHISH])).toEqual({ adopted: false, added: PHISH });
  });

  it("forgetting re-arms an account saved either way", async () => {
    h.settings.waba_template_baseline = { "100000000009": OURS };
    const { verifyTemplates, forgetTemplates, adoptTemplates } = await import("../templateguard");
    await adoptTemplates("100000000009", ["extra"]);
    await forgetTemplates("100000000009");
    expect((await verifyTemplates("100000000009", [...OURS, ...PHISH])).adopted).toBe(true);
  });
});

describe("the alert is shown, not hidden", () => {
  it("survives the plain-words filter with the template names in it", async () => {
    const { describeTemplates } = await import("../templateguard");
    const { plainError } = await import("../plainerror");
    const alert = describeTemplates(["login_otp"]);
    expect(plainError(alert)).toBe(alert);
    expect(plainError(alert)).toContain("login_otp");
    const many = describeTemplates(Array.from({ length: 9 }, (_, i) => `confirm_v2_en_x_${i}`));
    expect(plainError(many)).toBe(many);
  });
});

describe("\"These are ours\": clearing an alert for templates you made", () => {
  const own = (tenantId: string, wabaId: string) => ({ id: `ch-${wabaId}`, kind: "whatsapp", active: true, name: "Line", phoneId: `p${wabaId}`, wabaId, token: `tok-${wabaId}`, tenantId });

  it("adds what is on the business's own account to the known list, re-reading it from Meta", async () => {
    h.channels = [own(CUSTOMER, "300000000001")];
    const { verifyTemplates } = await import("../templateguard");
    await verifyTemplates("300000000001", []);                // recorded empty, as MindBird's was on 7 Dec
    h.live["300000000001"] = ["login_otp"];
    const { acceptTemplates } = await import("../health");
    expect(await acceptTemplates(CUSTOMER, "300000000001")).toEqual({ accepted: ["login_otp"] });
    expect(h.graphCalls.some(u => u.includes("/300000000001/message_templates"))).toBe(true);
    expect(await verifyTemplates("300000000001", ["login_otp"])).toEqual({ adopted: false, added: [] });
  });

  it("refuses another business's account, and calls nobody", async () => {
    h.channels = [own(COMPANY, "300000000002")];
    const { acceptTemplates } = await import("../health");
    await expect(acceptTemplates(CUSTOMER, "300000000002")).rejects.toThrow(/isn't one of yours/);
    expect(h.graphCalls).toEqual([]);
  });

  it("refuses an account no number of theirs is on", async () => {
    const { acceptTemplates } = await import("../health");
    await expect(acceptTemplates(CUSTOMER, "999999999999")).rejects.toThrow(/isn't one of yours/);
    await expect(acceptTemplates(CUSTOMER, "not-a-waba")).rejects.toThrow(/isn't one of yours/);
    expect(h.graphCalls).toEqual([]);
  });

  it("the deployment's main account is the company's alone", async () => {
    const { verifyTemplates } = await import("../templateguard");
    await verifyTemplates("900000000001", []);
    h.live["900000000001"] = ["login_otp"];
    const { acceptTemplates } = await import("../health");
    await expect(acceptTemplates(CUSTOMER, "900000000001")).rejects.toThrow(/isn't one of yours/);
    expect(await acceptTemplates(COMPANY, "900000000001")).toEqual({ accepted: ["login_otp"] });
  });

  it("drops the business's saved health run, so the next load re-checks", async () => {
    h.channels = [own(CUSTOMER, "300000000003")];
    h.settings["health_cache:" + CUSTOMER] = { at: new Date().toISOString(), checks: [{ key: "templates:300000000003", ok: false }] };
    const { acceptTemplates } = await import("../health");
    await acceptTemplates(CUSTOMER, "300000000003");
    expect(h.settings["health_cache:" + CUSTOMER]).toBeNull();
  });
});

describe("wiring", () => {
  const read = (p: string) => readFileSync(join(process.cwd(), p), "utf8");

  it("the health route takes the business from the session, admins only", () => {
    const route = read("src/app/api/admin/health/route.ts");
    expect(route).toMatch(/body\.acceptTemplates[\s\S]*acceptTemplates\(user\.tenantId, /);
    const post = route.slice(route.indexOf("export const POST"));
    expect(post.indexOf("requireRoleAdmin")).toBeLessThan(post.indexOf("acceptTemplates("));
  });

  it("templates made outside the template screen join the known list", () => {
    expect(read("src/app/api/admin/otp/route.ts")).toMatch(/adoptTemplates\(/);
    expect(read("src/app/api/admin/sequences/seed-rnr/templates/route.ts")).toMatch(/adoptTemplates\(/);
  });

  it("the failing template row offers \"These are ours\", behind a confirmation", () => {
    const page = read("src/app/admin/page.tsx");
    const card = page.slice(page.indexOf("function SystemHealthCard"), page.indexOf("function SystemHealthCard") + 12000);
    expect(card).toMatch(/c\.key\.startsWith\("templates:"\) && !c\.ok/);
    expect(card).toContain("These are ours");
    expect(card).toMatch(/await ask\(/);
    expect(card).toMatch(/acceptTemplates:/);
  });
});

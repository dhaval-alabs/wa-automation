// 15 Dec 2026: "Row ownership (stage 3)" failed with 102 rows owned by nobody,
// every one of them in wa_email_log, every one a health alert emailed to the
// owner since 9 Dec. The alert email was sent with no business, the log filed
// it under none, and with three businesses live the stage 3 check went red —
// which sent another unowned alert email every six hours. The check was
// feeding itself.
//
// Each check already says which business it is about (HealthCheck.tenantId),
// so the alert about it is filed there.
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";

const COMPANY = "00000000-0000-0000-0000-000000000001";
const h = vi.hoisted(() => ({
  platform: {} as Record<string, unknown>,
  mails: [] as { subject: string; tenantId?: string | null; kind?: string }[],
  apps: [] as unknown[],
}));

vi.mock("../channels", () => ({
  listChannels: async () => ([
    { id: "c9", kind: "whatsapp", active: true, name: "Their number", phoneId: "p9", wabaId: "w9", token: "t9", appId: "a9", tenantId: "BIZ-2" },
  ]),
  credsFor: async () => undefined,
}));
vi.mock("../store", () => ({ getSetting: async (_k: string, fb: unknown) => fb, setSetting: async () => undefined }));
vi.mock("../platformsettings", () => ({
  getPlatformSetting: async (k: string, fb: unknown) => (k in h.platform ? h.platform[k] : fb),
  setPlatformSetting: async (k: string, v: unknown) => { h.platform[k] = v; },
}));
// WhatsApp can't carry it (outside the 24-hour window), so it goes by email.
vi.mock("../whatsapp", async (orig) => ({
  ...(await orig<typeof import("../whatsapp")>()),
  sendText: async () => ({ error: "Re-engagement message" }),
}));
vi.mock("../mail", () => ({
  sendMail: async (m: { subject: string; tenantId?: string | null; kind?: string }) => { h.mails.push(m); return { ok: true }; },
  mailConfigured: () => true,
}));

const realFetch = globalThis.fetch;
const savedEnv = { ...process.env };
beforeAll(() => {
  // Every Graph call answers "no apps subscribed", so the number's webhook
  // check fails for BIZ-2 while the legal checks fail for the platform.
  globalThis.fetch = (async (url: unknown) => {
    if (!String(url).includes("graph.facebook.com")) return realFetch(url as string);
    return { ok: true, status: 200, json: async () => ({ data: h.apps }), text: async () => "{}" } as unknown as Response;
  }) as typeof fetch;
  process.env.ADMIN_USER = "owner@example.com";
  delete process.env.NEXT_PUBLIC_LEGAL_ENTITY;
  delete process.env.LEGAL_CONTACT_EMAIL;
  delete process.env.PUBLIC_CONTACT_EMAIL;
});
afterAll(() => { globalThis.fetch = realFetch; process.env = savedEnv; });
beforeEach(() => { h.platform = { alert_phone: "919000000001" }; h.mails = []; h.apps = []; });

const { drainHealthAlerts } = await import("../health");

describe("health alert emails are filed under the business they are about", () => {
  it("never under nobody", async () => {
    await drainHealthAlerts();
    expect(h.mails.length).toBeGreaterThan(1);
    expect(h.mails.filter(m => !m.tenantId)).toEqual([]);
  });

  it("a number's alert goes under that number's business, a platform alert under the company", async () => {
    await drainHealthAlerts();
    const theirs = h.mails.filter(m => m.subject.includes("Their number"));
    expect(theirs.length).toBeGreaterThan(0);
    expect(new Set(theirs.map(m => m.tenantId))).toEqual(new Set(["BIZ-2"]));
    const legal = h.mails.filter(m => /Legal pages|Privacy & terms/.test(m.subject));
    expect(legal.length).toBeGreaterThan(0);
    expect(new Set(legal.map(m => m.tenantId))).toEqual(new Set([COMPANY]));
  });

  it("the recovery note is filed the same way", async () => {
    await drainHealthAlerts();
    h.mails = [];
    // Next hour: our app is back on the number, so its announced failure recovers.
    h.platform.health_last_check = "";
    delete h.platform["health_cache:all"];       // an hour later the saved run is stale
    h.apps = [{ whatsapp_business_api_data: { id: "a9", name: "Ours" } }];
    await drainHealthAlerts();
    const recovered = h.mails.filter(m => /Recovered/.test(m.subject) && m.subject.includes("Their number"));
    expect(recovered.length).toBeGreaterThan(0);
    expect(new Set(recovered.map(m => m.tenantId))).toEqual(new Set(["BIZ-2"]));
  });
});

describe("every email the platform sends names its business", () => {
  // The email log is attribution for the owner, and 0098 makes tenant_id NOT
  // NULL on it. A sendMail call with no tenantId is a row owned by nobody.
  const files = (dir: string): string[] => readdirSync(dir).flatMap(n => {
    const p = join(dir, n);
    if (statSync(p).isDirectory()) return n === "__tests__" ? [] : files(p);
    return /\.tsx?$/.test(n) ? [p] : [];
  });
  it("each sendMail({...}) call passes tenantId", () => {
    const missing: string[] = [];
    for (const f of files(`${process.cwd()}/src`)) {
      const src = readFileSync(f, "utf8");
      let i = src.indexOf("sendMail({");
      while (i !== -1) {
        const call = src.slice(i, src.indexOf("})", i) + 2);
        if (!/\btenantId\b/.test(call)) missing.push(`${f.replace(`${process.cwd()}/`, "")}:${src.slice(0, i).split("\n").length}`);
        i = src.indexOf("sendMail({", i + 1);
      }
    }
    expect(missing).toEqual([]);
  });
});

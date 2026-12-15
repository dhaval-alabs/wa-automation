// "Why is everything red in System health when messages are coming?" (15 Dec 2026)
//
// The screen showed 9 red and 17 amber rows for six actual things:
//   • two numbers Meta no longer finds made SIX red and SIX amber rows each
//     pair: token, webhook, app access, then "could not read" profile, send
//     counts and templates, all the same fact;
//   • nine amber rows said Meta's analytics had no data yet, "likely a
//     reporting lag, not evidence of a problem" — a row that says it is not a
//     problem is not worth amber;
//   • the main number's missing Settings entry was said twice;
//   • the legal identity gap was said twice, both red.
//
// What this pins: one row per number Meta can't see (keeping that number's
// alert key), no amber for Meta's reporting delay, one row per fact — and a
// real security finding on the same account is never folded away.
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from "vitest";

const h = vi.hoisted(() => ({ platform: {} as Record<string, unknown> }));

vi.mock("../channels", () => ({
  listChannels: async () => ([
    { id: "c-dead", kind: "whatsapp", active: true, name: "Dead line", phoneId: "pdead", wabaId: "wdead", token: "t1", appId: "ours", tenantId: "T" },
    { id: "c-half", kind: "whatsapp", active: true, name: "Half line", phoneId: "phalf", wabaId: "whalf", token: "t2", appId: "ours", tenantId: "T" },
    { id: "c-fine", kind: "whatsapp", active: true, name: "Fine line", phoneId: "pfine", wabaId: "wfine", token: "t3", appId: "ours", tenantId: "T" },
  ]),
  credsFor: async () => undefined,
}));
vi.mock("../store", () => ({ getSetting: async (_k: string, fb: unknown) => fb, setSetting: async () => undefined }));
vi.mock("../platformsettings", () => ({
  getPlatformSetting: async (k: string, fb: unknown) => (k in h.platform ? h.platform[k] : fb),
  setPlatformSetting: async (k: string, v: unknown) => { h.platform[k] = v; },
}));
// We sent 95 yesterday and Meta's analytics have nothing yet.
vi.mock("../sendgap", async (orig) => ({
  ...(await orig<typeof import("../sendgap")>()),
  compareSends: async () => ({ skipped: false, day: "2026-12-14", metaSent: 0, accounted: 95, gap: -95, ratio: 0, alert: false, metaDataMissing: true }),
}));

const NOT_VISIBLE = { error: { code: 100, message: "Unsupported get request. Object with ID 'x' does not exist, cannot be loaded due to missing permissions, or does not support this operation" } };
const realFetch = globalThis.fetch;
const savedEnv = { ...process.env };
beforeAll(() => {
  globalThis.fetch = (async (url: unknown) => {
    const u = String(url);
    if (!u.includes("graph.facebook.com")) return realFetch(url as string);
    const answer = (status: number, body: unknown) => ({ ok: status < 400, status, json: async () => body, text: async () => JSON.stringify(body) } as unknown as Response);
    // "Dead line": neither its number nor its account exists for us any more.
    if (u.includes("pdead") || u.includes("wdead")) return answer(400, NOT_VISIBLE);
    // "Half line": the number is gone, but its account is readable — and has a stranger's app on it.
    if (u.includes("phalf")) return answer(400, NOT_VISIBLE);
    if (u.includes("whalf/subscribed_apps")) return answer(200, { data: [{ whatsapp_business_api_data: { id: "ours", name: "Ours" } }, { whatsapp_business_api_data: { id: "666", name: "Stranger" } }] });
    if (u.includes("subscribed_apps")) return answer(200, { data: [{ whatsapp_business_api_data: { id: "ours", name: "Ours" } }] });
    if (u.includes("message_templates")) return answer(200, { data: [] });
    if (u.includes("fields=status")) return answer(200, { status: "CONNECTED", quality_rating: "GREEN" });
    return answer(200, {});
  }) as typeof fetch;
  delete process.env.NEXT_PUBLIC_LEGAL_ENTITY;
  delete process.env.LEGAL_CONTACT_EMAIL;
  delete process.env.PUBLIC_CONTACT_EMAIL;
  // The main number from the environment, with no Settings entry.
  process.env.META_WA_PHONE_NUMBER_ID = "penv";
  process.env.META_WA_WABA_ID = "wenv";
  process.env.META_WA_ACCESS_TOKEN = "tenv";
});
afterAll(() => { globalThis.fetch = realFetch; process.env = savedEnv; });
beforeEach(() => { h.platform = {}; });

const { runHealthChecks } = await import("../health");
const run = () => runHealthChecks(undefined, { force: true });
const rowsFor = <C extends { label: string }>(checks: C[], name: string): C[] => checks.filter(c => c.label.startsWith(name));

describe("a number Meta can't see is one row, not six", () => {
  it("one red 'not connected' row, under the number's existing alert key, in plain words", async () => {
    const checks = await run();
    const dead = rowsFor(checks, "Dead line");
    expect(dead).toHaveLength(1);
    expect(dead[0]).toMatchObject({ key: "token:pdead", label: "Dead line — not connected", ok: false });
    expect(dead[0].detail).toMatch(/Settings → WhatsApp numbers/);
    expect(dead[0].detail).not.toMatch(/Unsupported get request|system user|token/i);
  });

  it("a real security finding on the same account is kept, never folded into 'not connected'", async () => {
    const checks = await run();
    const half = rowsFor(checks, "Half line");
    expect(half.find(c => c.key === "token:phalf")?.label).toBe("Half line — not connected");
    const apps = half.find(c => c.key === "wabaapps:whalf");
    expect(apps?.ok).toBe(false);
    expect(apps?.detail).toMatch(/Stranger/);
  });

  it("a working number keeps all its rows", async () => {
    const fine = rowsFor(await run(), "Fine line");
    expect(fine.map(c => c.key).sort()).toEqual(["profile:pfine", "sendgap:wfine", "templates:wfine", "token:pfine", "wabaapps:wfine", "webhook:wfine"].sort());
    expect(fine.find(c => c.key === "token:pfine")?.ok).toBe(true);
  });
});

describe("no amber for things that are not a problem", () => {
  it("Meta's analytics not reporting yet is not amber, and still says why", async () => {
    const gap = (await run()).find(c => c.key === "sendgap:wfine")!;
    expect(gap.ok).toBe(true);
    expect(gap.warn).toBeFalsy();
    expect(gap.detail).toMatch(/reporting lag/);
  });

  it("the main number's missing Settings entry is said once", async () => {
    const checks = await run();
    expect(checks.find(c => c.key === "env_number_unlisted")?.warn).toBe(true);
    const envGap = checks.find(c => c.key === "sendgap:wenv")!;
    expect(envGap.warn).toBeFalsy();
  });

  it("the missing legal identity is one red row, not two", async () => {
    const keys = (await run()).filter(c => !c.ok).map(c => c.key);
    expect(keys).toContain("legal-identity");
    expect(keys).not.toContain("legal-pages");
  });
});

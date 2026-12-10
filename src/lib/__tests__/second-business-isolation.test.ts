// The product as a SECOND business sees it.
//
// Mindbird began as AnalytixLabs' own tool ("the company", workspace A) and
// became multi-tenant afterwards, so defaults that meant "the business" can
// silently mean "the company" for everyone else. These tests run as business B
// — a brand-new self-serve workspace with no WhatsApp number of its own — next
// to the company, whose env number and credentials are configured, and check B
// never gets the company's number, credentials or accounts.
//
// Tenant enforcement (MINDBIRD_TENANT_DB) is OFF here, which is the harder
// case: there is no database context at all, so the only thing telling B's
// work from the company's is the caller record (tenantstore.callerStore).
//
// Companion files: second-business-rows.test.ts (B's and A's rows),
// second-business-health.test.ts, second-business-password.test.ts, and the
// source guard env-credential-readers.test.ts.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const COMPANY = "00000000-0000-0000-0000-000000000001";
const B = "bbbbbbbb-0000-4000-8000-00000000000b";
const ENV_TOKEN = "EAA-company-env-token-sentinel";
const ENV_PHONE = "1112638421941235";
const ENV_WABA = "222333444";
const ENV_AD_ACCOUNT = "act_987654321";
const ENV_PAGE = "55554444";

const H = vi.hoisted(() => ({
  graph: [] as string[],
  channels: [] as Record<string, unknown>[],
  principal: null as { tenantId: string; source: string; keyId?: string } | null,
}));

// No live database: any query is a test failure, not a network call.
vi.mock("../supabase", () => {
  const refuse = () => { throw new Error("test touched the database"); };
  return { db: refuse, serviceDb: refuse, setTenantClientResolver: () => {} };
});
// Every outbound HTTP call is recorded; none should happen for B.
vi.mock("../extfetch", async (orig) => ({
  ...(await orig<typeof import("../extfetch")>()),
  extFetch: async (url: string | URL) => { H.graph.push(String(url)); return new Response("{}", { status: 200 }); },
}));
vi.mock("../store", async (orig) => ({
  ...(await orig<typeof import("../store")>()),
  getSetting: async (_k: string, d: unknown) => d,   // B has saved no ad account / page
}));
vi.mock("@/lib/channels", async (orig) => ({
  ...(await orig<typeof import("../channels")>()),
  listChannels: async () => H.channels,
}));
vi.mock("@/lib/auth", async (orig) => ({
  ...(await orig<typeof import("../auth")>()),
  currentUser: async () => null,
  requireRoleAdmin: async () => true,
}));
vi.mock("../apikeys", async (orig) => ({
  ...(await orig<typeof import("../apikeys")>()),
  resolveApiKey: async () => H.principal,
}));
vi.mock("../ratelimit", async (orig) => ({
  ...(await orig<typeof import("../ratelimit")>()),
  rateLimit: async () => ({ allowed: true, retryAfterSec: 0 }),
}));
vi.mock("../featuregate", async (orig) => ({
  ...(await orig<typeof import("../featuregate")>()),
  featureGate: async () => null,
}));

const { callerStore } = await import("../tenantstore");
const { platformCredsAllowed } = await import("../platformcreds");
const { withTenantIfEnabled, enforcementEnabled } = await import("../tenantcontext");
const { getCreds, wabaCreds, fetchTemplates, createTemplate, sendText, sendTemplateSingle } = await import("../whatsapp");
const { listWaForms, createWaForm } = await import("../waforms");
const { getAdsAccountId, getAdsPageId, getAdAccount, setCampaignStatus } = await import("../ads");
const { bookingTenant } = await import("../booking");
const { workspaceId } = await import("../workspace");
const { keyScoped } = await import("../routescope");

const asB = <T,>(fn: () => T) => callerStore.run(B, fn);
const asCompany = <T,>(fn: () => T) => callerStore.run(COMPANY, fn);

const ENV = { ...process.env };
beforeEach(() => {
  delete process.env.MINDBIRD_TENANT_DB;
  process.env.META_WA_ACCESS_TOKEN = ENV_TOKEN;
  process.env.META_WA_PHONE_NUMBER_ID = ENV_PHONE;
  process.env.META_WA_WABA_ID = ENV_WABA;
  process.env.META_ADS_ACCESS_TOKEN = ENV_TOKEN;
  process.env.META_AD_ACCOUNT_ID = ENV_AD_ACCOUNT;
  process.env.META_ADS_PAGE_ID = ENV_PAGE;
  H.graph.length = 0;
  H.channels = [];
  H.principal = null;
  vi.stubGlobal("fetch", vi.fn(async (url: string | URL) => { H.graph.push(String(url)); return new Response("{}", { status: 200 }); }));
});
afterEach(() => { process.env = { ...ENV }; vi.unstubAllGlobals(); });

describe("B is not the company", () => {
  it("platformCredsAllowed(): false for B, true for the company and for work with no caller", () => {
    expect(enforcementEnabled()).toBe(false);
    expect(asB(() => platformCredsAllowed())).toBe(false);
    expect(asCompany(() => platformCredsAllowed())).toBe(true);
    expect(platformCredsAllowed()).toBe(true);
  });
});

describe("B's senders get no company credentials", () => {
  it("getCreds / wabaCreds with no number: nothing for B, the env number for the company", () => {
    for (const c of [asB(() => getCreds()), asB(() => wabaCreds())]) {
      expect(c.token).toBeUndefined();
      expect(c.wabaId).toBeUndefined();
    }
    expect(asB(() => getCreds()).phoneId).toBeUndefined();
    // Positive control: the company still has its env number.
    expect(asCompany(() => getCreds())).toMatchObject({ token: ENV_TOKEN, phoneId: ENV_PHONE, wabaId: ENV_WABA });
    expect(asCompany(() => wabaCreds())).toMatchObject({ token: ENV_TOKEN, wabaId: ENV_WABA });
  });

  it("B's own number that lacks a token or phone id never borrows the company's — even with no caller (a webhook)", () => {
    const own = { token: "EAA-b-own", phoneId: "p-b", wabaId: "w-b", appId: null, tenantId: B };
    // Work with no signed-in caller is exactly where platformCredsAllowed() says yes.
    for (const half of [{ ...own, token: "" }, { ...own, phoneId: "" }, { ...own, token: "", phoneId: "" }]) {
      const c = getCreds(half);
      expect(c.token).not.toBe(ENV_TOKEN);
      expect(c.phoneId).not.toBe(ENV_PHONE);
    }
    // B's complete number is used as it is.
    expect(getCreds(own)).toMatchObject({ token: "EAA-b-own", phoneId: "p-b" });
    // The company's own half-saved row keeps today's fallback (behaviour unchanged).
    const companyHalf = { ...own, token: "", tenantId: COMPANY };
    expect(getCreds(companyHalf).token).toBe(ENV_TOKEN);
  });

  it("sends, templates and WhatsApp forms fail as 'not configured' for B and never reach Meta", async () => {
    const r = await asB(() => Promise.all([
      sendText("919876543210", "hello"),
      sendTemplateSingle("919876543210", "welcome", "en"),
      createTemplate({ name: "x", language: "en", category: "UTILITY", bodyText: "hi" }),
      fetchTemplates().then(() => ({ error: "listed" }), (e: Error) => ({ error: e.message })),
      createWaForm("f", {}),
      listWaForms().then(() => ({ error: "listed" }), (e: Error) => ({ error: e.message })),
    ]));
    for (const x of r) expect(String((x as { error?: string }).error)).toMatch(/Missing META_WA_ACCESS_TOKEN|not configured|no .*number/i);
    expect(H.graph).toEqual([]);
  });

  it("ads: B sees no company ad account or Page, and every ads call fails before reaching Meta", async () => {
    expect(await asB(() => getAdsAccountId())).toBe("");
    expect(await asB(() => getAdsPageId())).toBe("");
    const acct = await asB(() => getAdAccount("987654321"));
    const pause = await asB(() => setCampaignStatus("120000000000", "PAUSED"));
    expect(acct.ok).toBe(false);
    expect(pause.ok).toBe(false);
    expect(acct.error).toMatch(/hasn.t connected its Facebook ad account/);
    expect(H.graph).toEqual([]);
    // Positive control: the company still reads its own.
    expect(await asCompany(() => getAdsAccountId())).toBe("987654321");
    expect(await asCompany(() => getAdsPageId())).toBe(ENV_PAGE);
  });
});

describe("B's work with no session still knows it is B (enforcement off)", () => {
  it("a webhook / widget / integration run for B records B as the caller; the company's is unchanged", async () => {
    const seen = await withTenantIfEnabled(B, async () => ({
      creds: platformCredsAllowed(), token: getCreds().token, booking: bookingTenant(), workspace: workspaceId(),
    }));
    expect(seen).toEqual({ creds: false, token: undefined, booking: B, workspace: B });

    const company = await withTenantIfEnabled(COMPANY, async () => ({
      creds: platformCredsAllowed(), token: getCreds().token, booking: bookingTenant(), workspace: workspaceId(),
    }));
    expect(company).toEqual({ creds: true, token: ENV_TOKEN, booking: COMPANY, workspace: COMPANY });
  });

  it("an API-key request from B (keyScoped) cannot send from the company's number", async () => {
    let inside: { creds: boolean; token?: string } | null = null;
    const handler = keyScoped("broadcast", async (_req: Request) => {
      inside = { creds: platformCredsAllowed(), token: getCreds().token };
      return new Response("ok");
    });
    H.principal = { tenantId: B, source: "tenant-key", keyId: "k1" };
    const res = await handler(new Request("https://x/api/broadcast", { method: "POST" }));
    // With isolation off B's key no longer reaches the handler at all
    // (tenantcontext.ts otherBusinessesAllowed) — stronger than the earlier
    // "runs, but without the company's number". That inner defence is still
    // covered by the withTenantIfEnabled(B) case above.
    expect(res.status).toBe(403);
    expect(inside).toBeNull();

    H.principal = { tenantId: COMPANY, source: "platform-env" };
    await handler(new Request("https://x/api/broadcast", { method: "POST" }));
    expect(inside).toEqual({ creds: true, token: ENV_TOKEN });
  });

  it("B's 'Ask your data' and digest read B's workspace, not the company's", () => {
    expect(asB(() => workspaceId())).toBe(B);
    expect(asCompany(() => workspaceId())).toBe(COMPANY);
    expect(workspaceId()).toBe(COMPANY);   // the cron's single unscoped pass is the company's
  });
});

describe("B's Settings → Numbers", () => {
  it("shows only B's own number — no env number, no company ids, no env mode", async () => {
    H.channels = [{ id: "ch-b", kind: "whatsapp", active: true, name: "B line", phoneId: "p-b", wabaId: "w-b", token: "EAA-b-own-token", tenantId: B }];
    const { GET } = await import("../../app/api/admin/channels/route");
    const d = await asB(async () => (await GET()).json());
    expect(d.envMode).toBe(false);
    expect(d.envPrimary).toBeNull();
    expect(d.channels.map((c: { id: string }) => c.id)).toEqual(["ch-b"]);
    const text = JSON.stringify(d);
    for (const s of [ENV_PHONE, ENV_WABA, ENV_TOKEN, "EAA-b-own-token"]) expect(text).not.toContain(s);
  });
});

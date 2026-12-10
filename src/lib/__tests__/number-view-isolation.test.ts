// A business sees ITS OWN number's WhatsApp limits — never the company's,
// never another business's (10 Dec).
//
// MindBird.in's Broadcast screen read "WhatsApp's limit for this number:
// couldn't check — WhatsApp credentials not configured". With no number named,
// the limits route and the daily-cap reader fell back to the deployment's own
// number (the company's), which no other business may use — so every other
// business saw nothing about its own number and got the 900 fallback cap.
//
// Channels here are scoped the way ownedBy() scopes them: a business lists and
// opens only its own rows. Every positive case is paired with a refusal.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const COMPANY = "00000000-0000-0000-0000-000000000001";
const B = "bbbbbbbb-0000-4000-8000-00000000000b";
const C = "cccccccc-0000-4000-8000-00000000000c";
const ENV_TOKEN = "EAA-company-env-token";
const ENV_PHONE = "111000111000";

type Ch = { id: string; tenantId: string; kind: string; name: string; token: string; phoneId: string; wabaId: string; active: boolean; isDefault: boolean };
const H = vi.hoisted(() => ({ channels: [] as Ch[], graph: [] as { url: string; auth: string | null }[] }));

vi.mock("../supabase", () => {
  const refuse = () => { throw new Error("test touched the database"); };
  return { db: refuse, serviceDb: refuse, setTenantClientResolver: () => {} };
});
vi.mock("@/lib/channels", async (orig) => {
  const { callerTenantId } = await import("../tenantstore");
  const mine = () => H.channels.filter(c => c.tenantId === callerTenantId());
  return {
    ...(await orig<typeof import("../channels")>()),
    listChannels: async () => mine(),
    getChannel: async (id: string) => mine().find(c => c.id === id) ?? null,
    credsFor: async (ref?: string | null) => (ref ? mine().find(c => c.id === ref) : undefined),
  };
});
vi.mock("@/lib/whatsapp", async (orig) => ({
  ...(await orig<typeof import("../whatsapp")>()),
  // Which number's templates were asked for — the number IS the answer here.
  fetchTemplates: async (creds?: { phoneId?: string }) => {
    if (!creds?.phoneId) throw new Error("Missing META_WA_ACCESS_TOKEN / META_WA_WABA_ID");
    return [{ name: `tpl-of-${creds.phoneId}`, status: "APPROVED" }];
  },
}));
vi.mock("@/lib/numberstate", () => ({ numberState: async () => null }));
vi.mock("@/lib/store", async (orig) => ({ ...(await orig<typeof import("../store")>()), dailySentCount: async () => 0 }));
vi.mock("@/lib/auth", async (orig) => ({ ...(await orig<typeof import("../auth")>()), requireAdmin: async () => true }));
vi.mock("@/lib/routescope", async (orig) => ({
  ...(await orig<typeof import("../routescope")>()),
  scoped: <A extends unknown[], R>(h: (...a: A) => Promise<R>) => h,
}));

const { callerStore } = await import("../tenantstore");
const { viewNumber } = await import("../numberview");
const { fetchMetaLimits } = await import("../quota");
const limits = await import("../../app/api/admin/broadcast/limits/route");
const templates = await import("../../app/api/admin/templates/route");

const as = <T,>(t: string, fn: () => T) => callerStore.run(t, fn);
const get = (t: string, q = "") => as(t, () => limits.GET(new Request(`https://x/api/admin/broadcast/limits${q}`))).then(r => r.json());
const ch = (id: string, tenantId: string, over: Partial<Ch> = {}): Ch => ({ id, tenantId, kind: "whatsapp", name: id, token: `EAA-${id}`, phoneId: `ph-${id}`, wabaId: `waba-${id}`, active: true, isDefault: false, ...over });

const ENV = { ...process.env };
beforeEach(() => {
  delete process.env.MINDBIRD_TENANT_DB;
  process.env.META_WA_ACCESS_TOKEN = ENV_TOKEN;
  process.env.META_WA_PHONE_NUMBER_ID = ENV_PHONE;
  process.env.META_WA_WABA_ID = "env-waba";
  H.channels = [ch("company-1", COMPANY), ch("b-off", B, { active: false }), ch("b-main", B), ch("c-1", C)];
  H.graph = [];
  vi.stubGlobal("fetch", vi.fn(async (input: string | URL, init?: RequestInit) => {
    const url = String(input);
    H.graph.push({ url, auth: (init?.headers as Record<string, string> | undefined)?.Authorization ?? null });
    if (url.includes("health_status")) return new Response(JSON.stringify({ health_status: { can_send_message: "AVAILABLE", entities: [] } }));
    return new Response(JSON.stringify({ display_phone_number: "+91 98765 43210", quality_rating: "GREEN", whatsapp_business_manager_messaging_limit: "TIER_250" }));
  }));
});
afterEach(() => { process.env = { ...ENV }; vi.unstubAllGlobals(); });

describe("viewNumber: which number a read-only view describes", () => {
  it("another business with no number named: its own first active number, else its primary", async () => {
    expect((await as(B, () => viewNumber()))?.phoneId).toBe("ph-b-main");
    H.channels.push(ch("b-primary", B, { isDefault: true }));
    expect((await as(B, () => viewNumber()))?.phoneId).toBe("ph-b-primary");
  });
  it("the company with no number named: the deployment's own, as before", async () => {
    expect(await as(COMPANY, () => viewNumber())).toBeUndefined();
  });
  it("a number id belonging to another business resolves to nothing", async () => {
    expect(await as(B, () => viewNumber("c-1"))).toBeUndefined();
    expect(await as(B, () => viewNumber("company-1"))).toBeUndefined();
    expect((await as(B, () => viewNumber("b-main")))?.phoneId).toBe("ph-b-main");
  });
  it("a business with no usable number gets nothing — never the deployment's", async () => {
    H.channels = H.channels.filter(c => c.tenantId !== B || c.id === "b-off");
    expect(await as(B, () => viewNumber())).toBeUndefined();
  });
});

describe("Broadcast → Daily sending limit", () => {
  it("B sees its own number's limit, quality and phone, read with its own login", async () => {
    const d = await get(B);
    expect(d.tier).toBe("TIER_250");
    expect(d.quality).toBe("GREEN");
    expect(d.metaError).toBeNull();
    expect(H.graph.length).toBeGreaterThan(0);
    for (const call of H.graph) {
      expect(call.auth).toBe("Bearer EAA-b-main");
      expect(call.url).not.toContain(ENV_PHONE);
      expect(call.url).not.toContain("ph-c-1");
    }
    expect(H.graph.some(c => c.url.includes("ph-b-main"))).toBe(true);
    expect(H.graph.some(c => c.url.includes("waba-b-main"))).toBe(true);
  });

  it("B naming another business's number gets nothing from Meta and a plain sentence", async () => {
    for (const other of ["c-1", "company-1"]) {
      H.graph = [];
      const d = await get(B, `?channelId=${other}`);
      expect(H.graph).toEqual([]);
      expect(d.tier).toBeNull();
      expect(d.metaError).toMatch(/No WhatsApp number/);
      expect(d.metaError).not.toMatch(/credential|META_|token/i);
    }
  });

  it("the company still reads its own deployment number", async () => {
    await get(COMPANY);
    expect(H.graph.every(c => c.auth === `Bearer ${ENV_TOKEN}`)).toBe(true);
    expect(H.graph.some(c => c.url.includes(ENV_PHONE))).toBe(true);
  });

  it("the daily cap every send path uses follows B's own tier, not the fallback", async () => {
    const m = await as(B, () => fetchMetaLimits(true));
    expect(m.tier).toBe("TIER_250");
    expect(H.graph.at(-1)!.auth).toBe("Bearer EAA-b-main");
    // C never gets B's cached answer
    H.channels = H.channels.filter(c => c.tenantId !== C);
    const c = await as(C, () => fetchMetaLimits());
    expect(c.tier).toBeNull();
  });
});

describe("Templates list with no number named", () => {
  const list = (t: string, q = "") => as(t, () => templates.GET(new Request(`https://x/api/admin/templates${q}`))).then(r => r.json());
  it("B gets its own number's templates", async () => {
    expect((await list(B)).templates.map((x: { name: string }) => x.name)).toEqual(["tpl-of-ph-b-main"]);
  });
  it("B naming another business's number gets none of its templates, and a plain sentence", async () => {
    const d = await list(B, "?channelId=c-1");
    expect(d.templates).toEqual([]);
    expect(d.notice).not.toMatch(/META_|TOKEN/);
  });
  it("the company keeps the deployment number's list", async () => {
    // the deployment number is env-only here, so the mock refuses it — the point is it was not B's or C's
    const d = await list(COMPANY);
    expect(JSON.stringify(d)).not.toMatch(/ph-b-main|ph-c-1/);
  });
});

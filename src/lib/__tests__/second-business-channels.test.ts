// A second business (B) and the company's numbers, Pages and Instagram
// accounts, with tenant isolation switched OFF — db() is the unconfined service
// client for everybody, so the only thing between B and the company's channels
// is the code naming the business itself.
//
// The fake client applies only the filters the code asks for. Every refusal is
// paired with a positive control, so an empty answer cannot pass for a correct
// one.
import { describe, it, expect, vi, beforeEach } from "vitest";
import { readFileSync } from "node:fs";

const COMPANY = "00000000-0000-0000-0000-000000000001";
const B = "bbbbbbbb-0000-4000-8000-00000000000b";

const H = vi.hoisted(() => ({
  tables: new Map<string, Record<string, unknown>[]>(),
  seq: 0,
  user: null as null | { email: string; name: string; role: string; tenantId: string; impersonating?: unknown },
  igFetched: [] as string[],
  uploaded: [] as (string | undefined)[],
  pages: [] as { id: string; name: string; token: string }[],
  igLive: { id: "", appScopedId: "", username: "" },
  igExchanged: 0,
}));

vi.mock("../supabase", () => {
  type R = Record<string, unknown>;
  const rows = (t: string) => { if (!H.tables.has(t)) H.tables.set(t, []); return H.tables.get(t)!; };
  function from(table: string) {
    let op: "select" | "update" | "insert" | "upsert" | "delete" = "select";
    let payload: R | R[] | null = null;
    const preds: ((r: R) => boolean)[] = [];
    const b: Record<string, unknown> = {};
    const chain = (f?: (r: R) => boolean) => { if (f) preds.push(f); return b; };
    Object.assign(b, {
      select: () => b,
      update: (p: R) => { op = "update"; payload = p; return b; },
      insert: (p: R | R[]) => { op = "insert"; payload = p; return b; },
      upsert: (p: R | R[]) => { op = "upsert"; payload = p; return b; },
      delete: () => { op = "delete"; return b; },
      eq: (c: string, v: unknown) => chain(r => r[c] === v),
      neq: (c: string, v: unknown) => chain(r => r[c] !== v),
      in: (c: string, vs: unknown[]) => chain(r => vs.includes(r[c])),
      is: (c: string, v: unknown) => chain(r => (r[c] ?? null) === v),
      order: () => b,
      limit: () => b,
      maybeSingle: () => run().then(({ data, error }) => {
        if (error) return { data: null, error };
        const d = data as R[];
        return d.length > 1 ? { data: null, error: { code: "PGRST116", message: "multiple rows" } } : { data: d[0] ?? null, error: null };
      }),
      single: () => run().then(({ data, error }) => {
        const d = data as R[];
        return error ? { data: null, error } : d.length === 1 ? { data: d[0], error: null } : { data: null, error: { code: "PGRST116", message: "not one row" } };
      }),
      then: (res: (v: unknown) => unknown, rej: (e: unknown) => unknown) => run().then(res, rej),
    });
    // Isolation off: the column default is the company.
    const stamp = (r: R): R => ({ id: `${table}-${++H.seq}`, tenant_id: COMPANY, ...r });
    async function run(): Promise<{ data: unknown; error: unknown }> {
      const all = rows(table);
      const hit = () => all.filter(r => preds.every(p => p(r)));
      if (op === "select") return { data: hit(), error: null };
      if (op === "update") { const h = hit(); for (const r of h) Object.assign(r, payload); return { data: h, error: null }; }
      if (op === "delete") { const h = hit(); for (const r of h) all.splice(all.indexOf(r), 1); return { data: h, error: null }; }
      const list = (Array.isArray(payload) ? payload : [payload!]).map(stamp);
      all.push(...list);
      return { data: list, error: null };
    }
    return b;
  }
  const client = { from, rpc: async () => ({ data: null, error: null }) };
  return { db: () => client, serviceDb: () => client, setTenantClientResolver: () => {} };
});

vi.mock("../auth", async (orig) => ({
  ...(await orig<typeof import("../auth")>()),
  currentUser: async () => H.user,
  requireAdmin: async () => !!H.user,
  requireRoleAdmin: async () => H.user?.role === "admin",
}));
vi.mock("../instagram", async (orig) => ({
  ...(await orig<typeof import("../instagram")>()),
  fetchIgMedia: async (a: { igUserId: string; token: string }) => { H.igFetched.push(a.token); return { media: [] }; },
}));
vi.mock("../whatsapp", async (orig) => ({
  ...(await orig<typeof import("../whatsapp")>()),
  uploadSampleMedia: async (_f: unknown, ch?: { token?: string }) => { H.uploaded.push(ch?.token); return { handle: "h1" }; },
  getBusinessProfile: async () => ({ profile: {} }),
}));
vi.mock("../displayname", () => ({
  getDisplayName: async () => ({ error: "n/a" }), requestDisplayName: async () => ({ ok: true }), applyDisplayName: async () => ({ ok: true }),
}));
vi.mock("../embeddedsignup", async (orig) => ({
  ...(await orig<typeof import("../embeddedsignup")>()),
  exchangeForLongLivedToken: async (t: string) => ({ ok: true, token: t }),
  grantedScopes: async () => ["pages_messaging", "pages_show_list"],
  resolveFacebookPages: async () => ({ ok: true, pages: H.pages }),
}));
vi.mock("../channels", async (orig) => ({
  ...(await orig<typeof import("../channels")>()),
  subscribePageToApp: async () => ({ ok: true, detail: "ok" }),
  subscribeIgToApp: async () => ({ ok: true, detail: "ok" }),
  resolveIgAccountId: async () => ({ id: H.igLive.id, appScopedId: H.igLive.appScopedId, username: H.igLive.username }),
}));
vi.mock("../iglogin", async (orig) => ({
  ...(await orig<typeof import("../iglogin")>()),
  exchangeIgCode: async () => { H.igExchanged++; return { ok: true, token: "short", permissions: ["instagram_business_basic"] }; },
  igLongLivedToken: async () => ({ ok: true, token: "IG-LONG-B" }),
}));

process.env.ADMIN_JWT_SECRET = "x".repeat(40);
delete process.env.MINDBIRD_TENANT_DB;

const { callerStore } = await import("../tenantstore");
const channels = await import("../channels");
const { signState, verifyState } = await import("../iglogin");

const t = (name: string) => { if (!H.tables.has(name)) H.tables.set(name, []); return H.tables.get(name)!; };
const asB = <T,>(fn: () => Promise<T>) => callerStore.run(B, fn);
const asCompany = <T,>(fn: () => Promise<T>) => callerStore.run(COMPANY, fn);
const admin = (tenantId: string, extra: Record<string, unknown> = {}) => ({ email: `admin@${tenantId === B ? "b" : "co"}.test`, name: "A", role: "admin", tenantId, ...extra });

beforeEach(() => {
  H.tables.clear();
  H.seq = 0;
  H.user = null;
  H.igFetched = [];
  H.uploaded = [];
  H.pages = [];
  H.igExchanged = 0;
  t("wa_channels").push(
    { id: "ch-a", kind: "whatsapp", name: "Company line", phone_number_id: "p-a", waba_id: "w-a", access_token: "EAA-COMPANY", is_default: true, active: true, tenant_id: COMPANY, created_at: "1" },
    { id: "ig-a", kind: "instagram", name: "@company", ig_user_id: "1784-a", access_token: "IG-COMPANY", is_default: false, active: true, tenant_id: COMPANY, created_at: "2" },
    { id: "fb-a", kind: "messenger", name: "Company Page", page_id: "page-a", access_token: "PAGE-COMPANY", is_default: false, active: true, tenant_id: COMPANY, created_at: "3" },
    { id: "ch-b", kind: "whatsapp", name: "B line", phone_number_id: "p-b", waba_id: "w-b", access_token: "EAA-B", is_default: false, active: true, tenant_id: B, created_at: "4" },
  );
});

// ── 1. A channel id from a request resolves only the asker's own channel ─────
describe("getChannel / listChannels answer for the asking business", () => {
  it("B cannot load the company's number by id; the company can", async () => {
    expect(await asB(() => channels.getChannel("ch-a"))).toBeNull();
    expect((await asB(() => channels.getChannel("ch-b")))?.token).toBe("EAA-B");          // control
    expect((await asCompany(() => channels.getChannel("ch-a")))?.token).toBe("EAA-COMPANY"); // control
    expect(await asCompany(() => channels.getChannel("ch-b"))).toBeNull();
    // credsFor is how senders turn an id into a token.
    expect(await asB(() => channels.credsFor("ch-a"))).toBeUndefined();
  });

  it("nobody asking (cron, webhooks) still resolves any channel", async () => {
    expect((await channels.getChannel("ch-a"))?.id).toBe("ch-a");
    expect((await channels.getChannel("ch-b"))?.id).toBe("ch-b");
  });

  it("B lists only B's channels with isolation off", async () => {
    expect((await asB(() => channels.listChannels())).map(c => c.id)).toEqual(["ch-b"]);
    expect((await asCompany(() => channels.listChannels())).map(c => c.id)).toEqual(["ch-a", "ig-a", "fb-a"]);
    expect((await asB(() => channels.listChannels({ allBusinesses: true }))).length).toBe(4);  // health sweep
  });

  it("B cannot delete or re-token the company's channel by id", async () => {
    await asB(() => channels.deleteChannel("ch-a"));
    await asB(() => channels.updateChannelToken("ch-a", "STOLEN"));
    const a = t("wa_channels").find(r => r.id === "ch-a")!;
    expect(a.access_token).toBe("EAA-COMPANY");
    await asCompany(() => channels.updateChannelToken("ch-a", "EAA-NEW"));   // control
    expect(a.access_token).toBe("EAA-NEW");
  });

  it("B's update of the company's id writes nothing, and B's new number is filed under B", async () => {
    await expect(asB(() => channels.saveChannel({ id: "ch-a", name: "mine now", phoneId: "p-a", wabaId: "w-a", token: "EAA-B" }))).rejects.toBeTruthy();
    expect(t("wa_channels").find(r => r.id === "ch-a")!.name).toBe("Company line");
    const saved = await asB(() => channels.saveChannel({ name: "B second", phoneId: "p-b2", wabaId: "w-b", token: "EAA-B" }));
    expect(saved.tenantId).toBe(B);
  });
});

describe("routes that take a channel id from the client", () => {
  it("ig-media: B naming the company's account is refused, and no id never falls back to the company's", async () => {
    H.user = admin(B);
    const { GET } = await import("../../app/api/admin/ig-media/route");
    const r1 = await GET(new Request("https://x/api/admin/ig-media?channelId=ig-a"));
    expect(r1.status).toBe(404);
    const r2 = await (await GET(new Request("https://x/api/admin/ig-media"))).json();
    expect(r2.error).toMatch(/Connect an Instagram account first/);
    expect(H.igFetched).toEqual([]);
    H.user = admin(COMPANY);   // control
    await GET(new Request("https://x/api/admin/ig-media?channelId=ig-a"));
    expect(H.igFetched).toEqual(["IG-COMPANY"]);
  });

  it("templates/media: B naming the company's number is refused before anything is uploaded", async () => {
    const form = () => {
      const f = new FormData();
      f.append("file", new File([new Uint8Array([1])], "x.png", { type: "image/png" }));
      f.append("channelId", "ch-a");
      return new Request("https://x/api/admin/templates/media", { method: "POST", body: f });
    };
    H.user = admin(B);
    const { POST } = await import("../../app/api/admin/templates/media/route");
    expect((await POST(form())).status).toBe(404);
    expect(H.uploaded).toEqual([]);
    H.user = admin(COMPANY);   // control
    expect((await POST(form())).status).toBe(200);
    expect(H.uploaded).toEqual(["EAA-COMPANY"]);
  });

  it("channels/profile: B naming the company's number is refused", async () => {
    H.user = admin(B);
    const { GET } = await import("../../app/api/admin/channels/profile/route");
    expect((await GET(new Request("https://x/api/admin/channels/profile?channelId=ch-a"))).status).toBe(404);
    H.user = admin(COMPANY);   // control
    expect((await GET(new Request("https://x/api/admin/channels/profile?channelId=ch-a"))).status).toBe(200);
  });

  it("channels DELETE: B's request for the company's number is 404 and deletes nothing", async () => {
    H.user = admin(B);
    const { DELETE } = await import("../../app/api/admin/channels/route");
    const res = await DELETE(new Request("https://x/api/admin/channels", { method: "DELETE", body: JSON.stringify({ id: "ch-a" }) }));
    expect(res.status).toBe(404);
    expect(t("wa_channels").some(r => r.id === "ch-a")).toBe(true);
  });
});

// ── 2. Connecting a Page / account another business already holds ───────────
describe("connect flows refuse another workspace's Page or account", () => {
  // Facebook keeps an earlier approval, so a popup the admin simply CLOSES
  // still hands back a login (seen 10 Dec: Page reconnected three times on X).
  // A login alone must never save anything — only an explicit Page pick does.
  it("Messenger onboarding: a login with ONE Page still asks first and saves nothing", async () => {
    H.user = admin(B);
    H.pages = [{ id: "page-b", name: "B Page", token: "PAGE-B" }];
    const before = JSON.stringify(t("wa_channels"));
    const { POST } = await import("../../app/api/admin/onboarding/messenger/route");
    const res = await POST(new Request("https://x/api/admin/onboarding/messenger", { method: "POST", body: JSON.stringify({ token: "user-token" }) }));
    expect(res.status).toBe(200);
    const d = await res.json();
    expect(d.needsPageChoice).toBe(true);
    expect(d.pages).toEqual([{ id: "page-b", name: "B Page" }]);
    expect(d.success).toBeUndefined();
    expect(JSON.stringify(t("wa_channels"))).toBe(before);
    // control: picking the Page connects it
    const ok = await POST(new Request("https://x/api/admin/onboarding/messenger", { method: "POST", body: JSON.stringify({ token: "user-token", pageId: "page-b" }) }));
    expect((await ok.json()).success).toBe(true);
    expect(t("wa_channels").filter(r => r.page_id === "page-b")).toHaveLength(1);
  });

  it("Messenger onboarding: B connecting the company's Page is refused and the company's row is untouched", async () => {
    H.user = admin(B);
    H.pages = [{ id: "page-a", name: "Company Page", token: "PAGE-B-LOGIN" }];
    const { POST } = await import("../../app/api/admin/onboarding/messenger/route");
    const res = await POST(new Request("https://x/api/admin/onboarding/messenger", { method: "POST", body: JSON.stringify({ token: "user-token", pageId: "page-a" }) }));
    expect(res.status).toBe(409);
    expect((await res.json()).error).toMatch(/connected to another workspace/);
    const a = t("wa_channels").find(r => r.id === "fb-a")!;
    expect(a.access_token).toBe("PAGE-COMPANY");
    expect(a.tenant_id).toBe(COMPANY);
    expect(t("wa_channels").filter(r => r.page_id === "page-a")).toHaveLength(1);
  });

  it("control: the company reconnecting its own Page updates it in place", async () => {
    H.user = admin(COMPANY);
    H.pages = [{ id: "page-a", name: "Company Page", token: "PAGE-COMPANY-2" }];
    const { POST } = await import("../../app/api/admin/onboarding/messenger/route");
    const res = await POST(new Request("https://x/api/admin/onboarding/messenger", { method: "POST", body: JSON.stringify({ token: "user-token", pageId: "page-a" }) }));
    expect(res.status).toBe(200);
    expect((await res.json()).channel.id).toBe("fb-a");
    expect(t("wa_channels").find(r => r.id === "fb-a")!.access_token).toBe("PAGE-COMPANY-2");
  });

  it("Instagram callback: B connecting the company's account is refused and the company's row is untouched", async () => {
    H.user = admin(B);
    H.igLive = { id: "1784-a", appScopedId: "2813-a", username: "company" };
    const state = signState(H.user.email, Date.now(), B);
    const { GET } = await import("../../app/api/admin/onboarding/instagram/callback/route");
    const html = await (await GET(new Request(`https://x/api/admin/onboarding/instagram/callback?code=c&state=${encodeURIComponent(state)}`))).text();
    expect(html).toMatch(/connected to another workspace/);
    const a = t("wa_channels").find(r => r.id === "ig-a")!;
    expect(a.access_token).toBe("IG-COMPANY");
    expect(a.tenant_id).toBe(COMPANY);
  });

  it("control: B connecting its own new Instagram account saves it under B", async () => {
    H.user = admin(B);
    H.igLive = { id: "1784-b", appScopedId: "2813-b", username: "bshop" };
    const state = signState(H.user.email, Date.now(), B);
    const { GET } = await import("../../app/api/admin/onboarding/instagram/callback/route");
    await GET(new Request(`https://x/api/admin/onboarding/instagram/callback?code=c&state=${encodeURIComponent(state)}`));
    const row = t("wa_channels").find(r => r.ig_user_id === "1784-b")!;
    expect(row.tenant_id).toBe(B);
    expect(row.access_token).toBe("IG-LONG-B");
  });

  it("the claim check itself: another business's id refuses, an own id is the prior row", async () => {
    expect(await asB(() => channels.claimForConnect("messenger", ["page-a"]))).toMatchObject({ ok: false, status: 409 });
    expect(await asB(() => channels.claimForConnect("whatsapp", ["p-a"]))).toMatchObject({ ok: false, status: 409 });
    const own = await asCompany(() => channels.claimForConnect("messenger", ["page-a"]));
    expect(own.ok && own.prior?.id).toBe("fb-a");
  });

  it("0133 adds the unique Page index only when no duplicates exist", () => {
    const sql = readFileSync(`${process.cwd()}/supabase/migrations/0133_messenger_page_unique.sql`, "utf8");
    expect(sql).toMatch(/create unique index wa_channels_messenger_page_uq\s+on wa_channels \(page_id\)\s+where kind = 'messenger' and page_id is not null/);
    expect(sql).toMatch(/having count\(\*\) > 1/);
    expect(sql).toMatch(/if dupes is not null then[\s\S]*return;/);
  });
});

// ── 3. "Only one default" is per business ────────────────────────────────────
describe("default number", () => {
  it("B marking its number default does not clear the company's default", async () => {
    await asB(() => channels.saveChannel({ id: "ch-b", name: "B line", phoneId: "p-b", wabaId: "w-b", token: "EAA-B", isDefault: true }));
    expect(t("wa_channels").find(r => r.id === "ch-a")!.is_default).toBe(true);
    expect(t("wa_channels").find(r => r.id === "ch-b")!.is_default).toBe(true);
  });

  it("control: the company's second default clears its own first", async () => {
    await asCompany(() => channels.saveChannel({ name: "Company 2", phoneId: "p-a2", wabaId: "w-a", token: "EAA-COMPANY", isDefault: true }));
    expect(t("wa_channels").find(r => r.id === "ch-a")!.is_default).toBe(false);
  });
});

// ── 4. Instagram connect state is bound to the business; no impersonated writes
describe("Instagram connect state and impersonation", () => {
  it("a state started in one workspace does not verify in another", () => {
    const now = 1_700_000_000_000;
    const st = signState("a@b.co.in", now, COMPANY);
    expect(verifyState(st, "a@b.co.in", now, COMPANY)).toEqual({ ok: true });          // control
    expect(verifyState(st, "a@b.co.in", now, B)).toEqual({ ok: false, reason: "different workspace" });
  });

  it("the callback refuses while impersonating, before the login code is spent", async () => {
    H.user = admin(B, { impersonating: { ofTenantId: B, ownTenantId: COMPANY, startedAt: 1 } });
    H.igLive = { id: "1784-b", appScopedId: "", username: "bshop" };
    const state = signState(H.user.email, Date.now(), B);
    const { GET } = await import("../../app/api/admin/onboarding/instagram/callback/route");
    const html = await (await GET(new Request(`https://x/api/admin/onboarding/instagram/callback?code=c&state=${encodeURIComponent(state)}`))).text();
    expect(html).toMatch(/Read-only while viewing as the platform owner/);
    expect(H.igExchanged).toBe(0);
    expect(t("wa_channels").some(r => r.ig_user_id === "1784-b")).toBe(false);
  });
});

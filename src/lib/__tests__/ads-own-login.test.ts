// A business connects ITS OWN Meta ad account with "Connect with Facebook".
//
// Until 10 Dec the Ads screen ran only on the company's (AnalytixLabs') login
// from the deployment env, so every other business — MindBird.in included —
// read "No Meta access token configured" with no way to fix it. Now each
// business stores its own login, sealed, under its own id.
//
// What this pins:
//   • a login alone saves nothing — even with ONE ad account the admin must
//     pick it (a closed Facebook popup can still return a login);
//   • the pick only works for the admin who signed in, within 15 minutes, and
//     only for an account Facebook listed;
//   • the login is checked against the account BEFORE anything is saved;
//   • once saved, the business's ads calls use its own login, and the company
//     keeps its env login;
//   • the login is never stored or returned in plain text.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const COMPANY = "00000000-0000-0000-0000-000000000001";
const B = "bbbbbbbb-0000-4000-8000-00000000000b";
const ENV_TOKEN = "EAA-company-env-token-sentinel";
const B_LOGIN = "EAA-b-long-lived-login";
const ACCT = "1234567893227";

const H = vi.hoisted(() => ({
  secrets: [] as Record<string, unknown>[],
  settings: new Map<string, unknown>(),
  calls: [] as { url: string; auth: string | null }[],
  user: { email: "admin@b.test", name: "B Admin", role: "admin" } as { email: string; name: string; role: string },
  accounts: [{ account_id: "1234567893227", name: "B ads", currency: "INR", account_status: 1 }] as Record<string, unknown>[],
  accountOk: true,
}));

vi.mock("../supabase", () => {
  type R = Record<string, unknown>;
  function from(table: string) {
    if (table !== "tenant_secrets") throw new Error(`unexpected table ${table}`);
    let op: "select" | "upsert" | "delete" = "select";
    let payload: R | null = null;
    const preds: [string, unknown][] = [];
    const match = (r: R) => preds.every(([k, v]) => r[k] === v);
    const run = () => {
      if (op === "upsert") {
        const p = payload!;
        const i = H.secrets.findIndex(r => r.tenant_id === p.tenant_id && r.key === p.key);
        if (i >= 0) H.secrets[i] = { ...H.secrets[i], ...p }; else H.secrets.push({ ...p });
        return { data: null, error: null };
      }
      if (op === "delete") { H.secrets = H.secrets.filter(r => !match(r)); return { data: null, error: null }; }
      return { data: H.secrets.filter(match), error: null };
    };
    const b: Record<string, unknown> = {
      select: () => b,
      eq: (k: string, v: unknown) => { preds.push([k, v]); return b; },
      upsert: (p: R) => { op = "upsert"; payload = p; return b; },
      delete: () => { op = "delete"; return b; },
      maybeSingle: async () => { const r = run(); return { data: (r.data as R[] | null)?.[0] ?? null, error: null }; },
      then: (res: (v: unknown) => unknown, rej?: (e: unknown) => unknown) => Promise.resolve(run()).then(res, rej),
    };
    return b;
  }
  return { db: () => ({ from }), serviceDb: () => ({ from }), setTenantClientResolver: () => {} };
});

vi.mock("../store", async (orig) => {
  const { callerTenantId } = await import("../tenantstore");
  return {
    ...(await orig<typeof import("../store")>()),
    getSetting: async (k: string, d: unknown) => H.settings.get(`${callerTenantId()}:${k}`) ?? d,
    setSetting: async (k: string, v: unknown) => { H.settings.set(`${callerTenantId()}:${k}`, v); },
  };
});
vi.mock("@/lib/auth", async (orig) => ({
  ...(await orig<typeof import("../auth")>()),
  currentUser: async () => H.user,
  requireRoleAdmin: async () => H.user.role === "admin",
}));
vi.mock("@/lib/routescope", async (orig) => ({
  ...(await orig<typeof import("../routescope")>()),
  scoped: <A extends unknown[], R>(h: (...a: A) => Promise<R>) => h,
}));
vi.mock("@/lib/team", async (orig) => ({ ...(await orig<typeof import("../team")>()), logActivity: () => {} }));

const { callerStore } = await import("../tenantstore");
const { clearSecretCache } = await import("../tenantsecrets");
const { getAdAccount, getAdsAccountId, adsLoginSource } = await import("../ads");
const route = await import("../../app/api/admin/meta/connect/route");

const asB = <T,>(fn: () => T) => callerStore.run(B, fn);
const asCompany = <T,>(fn: () => T) => callerStore.run(COMPANY, fn);
const post = (body: unknown) => asB(() => route.POST(new Request("https://x/api/admin/meta/connect", { method: "POST", body: JSON.stringify(body) })));

const ENV = { ...process.env };
beforeEach(() => {
  process.env.META_WA_ACCESS_TOKEN = ENV_TOKEN;
  process.env.META_ADS_ACCESS_TOKEN = ENV_TOKEN;
  process.env.META_WA_APP_ID = "app-1";
  process.env.META_APP_SECRET = "app-secret";
  process.env.ADMIN_JWT_SECRET = "x".repeat(48);
  H.secrets = []; H.settings.clear(); H.calls = [];
  H.user = { email: "admin@b.test", name: "B Admin", role: "admin" };
  H.accounts = [{ account_id: ACCT, name: "B ads", currency: "INR", account_status: 1 }];
  H.accountOk = true;
  clearSecretCache();
  vi.stubGlobal("fetch", vi.fn(async (input: string | URL, init?: RequestInit) => {
    const url = String(input);
    const auth = (init?.headers as Record<string, string> | undefined)?.Authorization ?? null;
    H.calls.push({ url, auth });
    const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status });
    if (url.includes("/oauth/access_token") && url.includes("code=")) return json({ access_token: "EAA-b-short" });
    if (url.includes("/oauth/access_token") && url.includes("fb_exchange_token")) return json({ access_token: B_LOGIN });
    if (url.includes("/me/adaccounts")) return json({ data: H.accounts });
    if (url.includes("/me/permissions")) return json({ data: [{ permission: "ads_read", status: "granted" }] });
    if (/\/act_\d+\?/.test(url)) return H.accountOk
      ? json({ name: "B ads", currency: "INR", account_status: 1, timezone_name: "Asia/Kolkata" })
      : json({ error: { message: "(#200) Ad account owner has NOT grant ads_management or ads_read permission" } }, 400);
    return json({});
  }));
});
afterEach(() => { process.env = { ...ENV }; vi.unstubAllGlobals(); });

describe("Connect with Facebook for ads", () => {
  it("a login with ONE ad account still asks first, and saves no login or account", async () => {
    const res = await post({ code: "fb-code" });
    expect(res.status).toBe(200);
    const d = await res.json();
    expect(d.needsAccountChoice).toBe(true);
    expect(d.accounts).toEqual([{ id: ACCT, name: "B ads", currency: "INR" }]);
    expect(d.success).toBeUndefined();
    expect(JSON.stringify(d)).not.toContain("EAA");
    expect(await asB(() => adsLoginSource())).toBe("none");
    expect(await asB(() => getAdsAccountId())).toBe("");
    // the parked login is sealed, never plain text
    expect(JSON.stringify(H.secrets)).not.toContain(B_LOGIN);
  });

  it("picking the account checks it with the new login, then saves both for B only", async () => {
    await post({ code: "fb-code" });
    const res = await post({ accountId: `act_${ACCT}` });
    const d = await res.json();
    expect(d.success).toBe(true);
    expect(d.connected).toBe(true);
    expect(await asB(() => adsLoginSource())).toBe("own");
    expect(await asB(() => getAdsAccountId())).toBe(ACCT);
    expect(JSON.stringify(H.secrets)).not.toContain(B_LOGIN);
    // B's ads calls now carry B's own login
    H.calls = [];
    const acct = await asB(() => getAdAccount(ACCT));
    expect(acct.ok).toBe(true);
    expect(H.calls.at(-1)!.auth).toBe(`Bearer ${B_LOGIN}`);
    // the company is untouched: still its env login, its own source
    H.calls = [];
    await asCompany(() => getAdAccount("1234567892388"));
    expect(H.calls.at(-1)!.auth).toBe(`Bearer ${ENV_TOKEN}`);
    expect(await asCompany(() => adsLoginSource())).toBe("server");
  });

  it("a pick by a different admin, of an unlisted account, or with no sign-in is refused", async () => {
    expect((await post({ accountId: ACCT })).status).toBe(410);          // never signed in
    await post({ code: "fb-code" });
    expect((await post({ accountId: "9999999" })).status).toBe(400);       // not in Facebook's list
    H.user = { email: "other@b.test", name: "Other", role: "admin" };
    expect((await post({ accountId: ACCT })).status).toBe(410);          // someone else's sign-in
    expect(await asB(() => adsLoginSource())).toBe("none");
  });

  it("a sign-in older than 15 minutes has expired", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      vi.setSystemTime(new Date("2026-12-10T08:00:00Z"));
      await post({ code: "fb-code" });
      vi.setSystemTime(new Date("2026-12-10T08:16:00Z"));
      expect((await post({ accountId: ACCT })).status).toBe(410);
      expect(await asB(() => adsLoginSource())).toBe("none");
    } finally { vi.useRealTimers(); }
  });

  it("if Meta refuses the account with the new login, nothing is saved", async () => {
    await post({ code: "fb-code" });
    H.accountOk = false;
    const res = await post({ accountId: ACCT });
    expect(res.status).toBe(502);
    expect(await asB(() => adsLoginSource())).toBe("none");
    expect(await asB(() => getAdsAccountId())).toBe("");
  });

  it("a pasted token is checked against the account before it is saved", async () => {
    H.accountOk = false;
    expect((await post({ manualToken: "EAA-pasted", accountId: ACCT })).status).toBe(502);
    expect(await asB(() => adsLoginSource())).toBe("none");
    H.accountOk = true;
    const ok = await (await post({ manualToken: "EAA-pasted", accountId: `act_${ACCT}` })).json();
    expect(ok.success).toBe(true);
    expect(await asB(() => adsLoginSource())).toBe("own");
    expect(JSON.stringify(H.secrets)).not.toContain("EAA-pasted");
  });

  it("members cannot connect", async () => {
    H.user = { email: "m@b.test", name: "Member", role: "member" };
    expect((await post({ code: "fb-code" })).status).toBe(403);
  });

  it("disconnect removes B's login and account, and leaves the company's alone", async () => {
    await post({ code: "fb-code" });
    await post({ accountId: ACCT });
    const res = await asB(() => route.DELETE());
    expect(res.status).toBe(200);
    expect(await asB(() => adsLoginSource())).toBe("none");
    expect(await asB(() => getAdsAccountId())).toBe("");
    expect(await asCompany(() => adsLoginSource())).toBe("server");
  });

  it("B with no login of its own gets a plain next step, and nothing reaches Meta", async () => {
    H.calls = [];
    const acct = await asB(() => getAdAccount(ACCT));
    expect(acct.ok).toBe(false);
    expect(acct.error).toMatch(/Connect with Facebook/);
    expect(H.calls).toEqual([]);
  });
});

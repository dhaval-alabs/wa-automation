// A second business B, with tenant enforcement (MINDBIRD_TENANT_DB) OFF and ON.
//
// With enforcement off currentTenantId() is null for EVERY request, so any
// module deciding "which business" from it alone treated B as the company: the
// company's env AI and CRM keys, the company's AI personas and functions, no
// suspension, and every business's secrets and API keys. The caller record
// (tenantstore callerStore) is what tells B apart in that mode.
//
// The fake database below is unconfined, like the service client every request
// runs on with enforcement off (and the company runs on always): a query sees
// every business's rows unless it filters by business itself, and an insert
// that does not name its business is stamped as the company's, which is what
// the tenant_id column default does on a service connection.
//
// Companion: second-business-off-mode-routes.test.ts (creatives route).
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const COMPANY = "00000000-0000-0000-0000-000000000001";
const B = "bbbbbbbb-0000-4000-8000-00000000000b";

type Row = Record<string, unknown>;

const H = vi.hoisted(() => ({
  tables: {} as Record<string, Record<string, unknown>[]>,
  rpcs: [] as { fn: string; args: Record<string, unknown> }[],
  genaiKeys: [] as string[],
  principal: null as { tenantId: string; source: string; keyId?: string; scopes?: string[] } | null,
  member: null as null | { email: string; name: string; role: string; tokenVersion: number; tenantId: string },
  signups: [] as unknown[],
  otps: [] as string[],
  seq: 0,
}));

function query(table: string) {
  const filters: ((r: Row) => boolean)[] = [];
  let op: "select" | "insert" | "update" | "upsert" | "delete" = "select";
  let payload: Row | Row[] | null = null;
  const rows = () => (H.tables[table] ??= []);
  const stamp = (r: Row): Row => {
    const out = { ...r };
    if (out.tenant_id == null) out.tenant_id = COMPANY;   // the column default, unconfined
    if (!out.id) out.id = `row-${++H.seq}`;
    return out;
  };
  const matching = () => rows().filter(r => filters.every(f => f(r)));
  const exec = (): { data: Row[]; error: null } => {
    switch (op) {
      case "insert": {
        const list = (Array.isArray(payload) ? payload : [payload as Row]).map(stamp);
        rows().push(...list);
        return { data: list, error: null };
      }
      case "update": {
        const m = matching();
        for (const r of m) Object.assign(r, payload);
        return { data: m, error: null };
      }
      case "delete": {
        const m = matching();
        H.tables[table] = rows().filter(r => !m.includes(r));
        return { data: m, error: null };
      }
      case "upsert": {
        const r = stamp(payload as Row);
        const ex = rows().find(x => x.tenant_id === r.tenant_id && x.key === r.key);
        if (ex) Object.assign(ex, r); else rows().push(r);
        return { data: [r], error: null };
      }
      default:
        return { data: matching(), error: null };
    }
  };
  const q: Record<string, unknown> = {
    select: () => q,
    eq: (c: string, v: unknown) => { filters.push(r => r[c] === v); return q; },
    neq: (c: string, v: unknown) => { filters.push(r => r[c] !== v); return q; },
    is: (c: string, v: unknown) => { filters.push(r => (r[c] ?? null) === v); return q; },
    not: (c: string, _op: string, v: unknown) => { filters.push(r => (r[c] ?? null) !== v); return q; },
    order: () => q,
    limit: () => q,
    insert: (p: Row | Row[]) => { op = "insert"; payload = p; return q; },
    update: (p: Row) => { op = "update"; payload = p; return q; },
    upsert: (p: Row) => { op = "upsert"; payload = p; return q; },
    delete: () => { op = "delete"; return q; },
    maybeSingle: async () => {
      const d = exec().data;
      if (d.length > 1) return { data: null, error: { message: "multiple rows" } };
      return { data: d[0] ?? null, error: null };
    },
    single: async () => ({ data: exec().data[0] ?? null, error: null }),
    then: (res: (v: unknown) => unknown, rej?: (e: unknown) => unknown) => Promise.resolve(exec()).then(res, rej),
  };
  return q;
}
function fakeDb() {
  return {
    from: (t: string) => query(t),
    rpc: (fn: string, args: Record<string, unknown>) => {
      H.rpcs.push({ fn, args });
      if (fn === "ai_meter_check") return Promise.resolve({ data: [{ allowed: true, used_micros: 0 }], error: null });
      return Promise.resolve({ data: null, error: null });
    },
  };
}

vi.mock("../supabase", () => ({ db: () => fakeDb(), serviceDb: () => fakeDb(), setTenantClientResolver: () => {} }));
vi.mock("../tenantdb", async (orig) => ({ ...(await orig<typeof import("../tenantdb")>()), tenantDb: async () => fakeDb() }));
vi.mock("../tenantpreflight", () => ({ verifyTenantDb: async () => ({ ok: true }) }));
vi.mock("@google/genai", () => ({
  GoogleGenAI: class {
    constructor(o: { apiKey: string }) { H.genaiKeys.push(o.apiKey); }
    models = {
      generateContent: async () => ({ text: "hi", usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 5 } }),
      embedContent: async () => ({ embeddings: [] }),
    };
  },
}));
vi.mock("../planlimits", () => ({ aiCreditsFor: async () => 100 }));
vi.mock("../kb", () => ({ embedTexts: async () => [[0.1, 0.2, 0.3]] }));
vi.mock("../store", async (orig) => ({
  ...(await orig<typeof import("../store")>()),
  getSetting: async (_k: string, d: unknown) => d,
  setSetting: async () => {},
  setContactAttributes: async () => {},
}));
vi.mock("../apikeys", async (orig) => ({
  ...(await orig<typeof import("../apikeys")>()),
  resolveApiKey: async () => H.principal && { scopes: [], ...H.principal },
}));
vi.mock("../ratelimit", async (orig) => ({
  ...(await orig<typeof import("../ratelimit")>()),
  rateLimit: async () => ({ allowed: true, retryAfterSec: 0 }),
}));
vi.mock("../featuregate", async (orig) => ({ ...(await orig<typeof import("../featuregate")>()), featureGate: async () => null }));
vi.mock("@/lib/auth", async (orig) => ({
  ...(await orig<typeof import("../auth")>()),
  currentUser: async () => null,
  checkCredentials: () => false,
  createPendingTicket: async () => "ticket",
  createSession: async () => "session-token",
}));
vi.mock("@/lib/team", async (orig) => ({
  ...(await orig<typeof import("../team")>()),
  verifyTeamLogin: async () => H.member,
  logActivity: () => {},
}));
vi.mock("@/lib/loginthrottle", () => ({
  loginKey: () => "k", loginThrottle: async () => ({ allowed: true }),
  recordLoginFailure: async () => {}, clearLoginFailures: async () => {}, recentAttempts: async () => 0,
}));
vi.mock("@/lib/twofactor", () => ({ twoFactorStatus: async () => ({ available: true, enrolled: true }) }));
vi.mock("@/lib/tenantdelete", () => ({ signInBlockedReason: async () => null }));
vi.mock("@/lib/signup", () => ({
  signupOpen: () => true,
  validate: () => null,
  emailTaken: async () => false,
  SignupError: class extends Error { field = ""; status = 400; },
  signup: async (body: unknown) => { H.signups.push(body); return { tenant: { id: B, name: "B", slug: "b" }, user: { email: "b@b.test", name: "B" } }; },
}));
vi.mock("@/lib/emailverify", () => ({ sendVerification: async () => {} }));
vi.mock("@/lib/otp", () => ({ issueOtp: async (p: string) => { H.otps.push(p); return {}; }, OTP_EXPIRY_MINUTES: 10 }));
// Account codes go out from the platform's number (accountcodes.ts); here they
// pass straight to the code stub above, which is what this file checks.
vi.mock("@/lib/accountcodes", async () => {
  const otp = await import("@/lib/otp");
  return { sendAccountCode: (p: string) => otp.issueOtp(p), checkAccountCode: (p: string, c: string) => otp.verifyOtp(p, c) };
});
vi.mock("next/server", async (orig) => ({ ...(await orig<typeof import("next/server")>()), after: () => {} }));

const { callerStore, tenantStore } = await import("../tenantstore");
const { otherBusinessesAllowed, businessUnavailableReason, BUSINESS_UNAVAILABLE_MESSAGE, enforcementEnabled } = await import("../tenantcontext");
const { aiTenantId } = await import("../ai-tenant");
const { resolveGeminiKey, genai, clearGenaiClients, clearProviderChoiceCache } = await import("../genai");
const { tenantSecret, setTenantSecret, clearTenantSecret, secretStates, clearSecretCache, encryptValue } = await import("../tenantsecrets");
const { sendBlockedReason, clearSendGateCache } = await import("../sendgate");
const { listAgents, getActiveAgent, saveAgent, deleteAgent, listFunctions } = await import("../aihub");
const { listApiKeys, revokeApiKey } = await import("../apikeys");
const { keyScoped } = await import("../routescope");

type Mode = "off" | "on";
const MODES: Mode[] = ["off", "on"];
function setMode(m: Mode) {
  if (m === "on") {
    process.env.SUPABASE_JWT_SECRET = "s".repeat(40);
    process.env.MINDBIRD_TENANT_DB = "on";
  } else {
    delete process.env.MINDBIRD_TENANT_DB;
    delete process.env.SUPABASE_JWT_SECRET;
  }
}
/** Run as business `t` the way a request does in each mode. */
function as<T>(m: Mode, t: string, fn: () => T): T {
  if (m === "off") return callerStore.run(t, fn);
  return tenantStore.run({ tenantId: t, client: fakeDb() as never }, fn);
}

const ENV = { ...process.env };
beforeEach(() => {
  setMode("off");
  process.env.ADMIN_JWT_SECRET = "k".repeat(48);
  process.env.GEMINI_API_KEY = "company-env-gemini";
  process.env.MANAGED_GEMINI_API_KEY = "mindbird-managed-gemini";
  process.env.LSQ_ACCESS_KEY = "company-env-lsq";
  process.env.AI_OPENAI_API_KEY = "company-env-openai";
  H.tables = {
    tenants: [
      { id: COMPANY, name: "Company", slug: "co", status: "active", created_at: "2026-01-01" },
      { id: B, name: "B", slug: "b", status: "active", created_at: "2026-11-01" },
    ],
  };
  H.rpcs = []; H.genaiKeys = []; H.principal = null; H.member = null; H.signups = []; H.otps = [];
  clearSecretCache(); clearGenaiClients(); clearProviderChoiceCache(); clearSendGateCache();
});
afterEach(() => { process.env = { ...ENV }; });

const setStatus = (t: string, status: string) => {
  (H.tables.tenants.find(r => r.id === t) as Row).status = status;
  clearSendGateCache();
};

// ── Fix 1: "which business" decisions honour the caller (enforcement off) ────
describe("fix 1 — B is not the company when enforcement is off", () => {
  it("aiTenantId(): B's work is B's; the company and no-caller work stay the company's", () => {
    expect(enforcementEnabled()).toBe(false);
    expect(as("off", B, () => aiTenantId())).toBe(B);
    expect(as("off", COMPANY, () => aiTenantId())).toBe(COMPANY);
    expect(aiTenantId()).toBe(COMPANY);
  });

  it("resolveGeminiKey(): B gets Mindbird's managed key as 'platform', never the company's env key", async () => {
    expect(await as("off", B, () => resolveGeminiKey())).toEqual({ apiKey: "mindbird-managed-gemini", keySource: "platform", tenantId: B });
    // Positive controls: the company keeps its own key, and so does platform work.
    expect(await as("off", COMPANY, () => resolveGeminiKey())).toMatchObject({ apiKey: "company-env-gemini", keySource: "company" });
    expect(await resolveGeminiKey()).toMatchObject({ apiKey: "company-env-gemini", keySource: "company" });
  });

  it("B's own saved key is B's ('own')", async () => {
    H.tables.tenant_secrets = [{ tenant_id: B, key: "GEMINI_API_KEY", value_enc: encryptValue("b-own-gemini") }];
    expect(await as("off", B, () => resolveGeminiKey())).toMatchObject({ apiKey: "b-own-gemini", keySource: "own", tenantId: B });
  });

  it("genai(): B's call is metered against B on the managed key; the company's is not metered", async () => {
    const r = await as("off", B, async () => (await genai("reply")).models.generateContent({ model: "gemini-2.5-flash", contents: "hi" }));
    expect(r).toBeTruthy();
    expect(H.genaiKeys).toEqual(["mindbird-managed-gemini"]);
    expect(H.rpcs.find(c => c.fn === "ai_meter_check")?.args.p_tenant).toBe(B);
    expect(H.rpcs.find(c => c.fn === "ai_spend_record")?.args).toMatchObject({ p_tenant: B, p_key_source: "platform" });

    H.rpcs = []; H.genaiKeys = [];
    await as("off", COMPANY, async () => (await genai("reply")).models.generateContent({ model: "gemini-2.5-flash", contents: "hi" }));
    expect(H.genaiKeys).toEqual(["company-env-gemini"]);
    expect(H.rpcs.some(c => c.fn === "ai_meter_check")).toBe(false);
    expect(H.rpcs.find(c => c.fn === "ai_spend_record")?.args).toMatchObject({ p_tenant: COMPANY, p_key_source: "company" });
  });

  it("tenantSecret(): B never reads the company's env LeadSquared or provider keys", async () => {
    expect(await as("off", B, () => tenantSecret("LSQ_ACCESS_KEY"))).toBe("");
    expect(await as("off", B, () => tenantSecret("AI_OPENAI_API_KEY"))).toBe("");
    expect(await as("off", COMPANY, () => tenantSecret("LSQ_ACCESS_KEY"))).toBe("company-env-lsq");
    expect(await tenantSecret("AI_OPENAI_API_KEY")).toBe("company-env-openai");
  });

  it("sendBlockedReason(): a suspended or cancelled B cannot send; the company and platform work can", async () => {
    setStatus(B, "suspended");
    expect(await as("off", B, () => sendBlockedReason())).toMatch(/suspended/i);
    setStatus(B, "cancelled");
    expect(await as("off", B, () => sendBlockedReason())).toMatch(/cancelled/i);
    setStatus(B, "active");
    expect(await as("off", B, () => sendBlockedReason())).toBeNull();
    setStatus(B, "suspended");
    expect(await as("off", COMPANY, () => sendBlockedReason())).toBeNull();
    expect(await sendBlockedReason()).toBeNull();
  });

  describe.each(MODES)("aihub, enforcement %s", (mode) => {
    beforeEach(() => {
      setMode(mode);
      H.tables.wa_ai_agents = [
        { id: "ag-a", tenant_id: COMPANY, name: "Company agent", active: true },
        { id: "ag-b", tenant_id: B, name: "B agent", active: false },
      ];
      H.tables.wa_ai_functions = [
        { id: "fn-a", tenant_id: COMPANY, name: "capture", webhook_url: "https://company.example/hook", active: true },
      ];
    });

    it("B reads only B's agents and functions — never the company's persona or webhook", async () => {
      expect((await as(mode, B, () => listAgents())).map(a => a.name)).toEqual(["B agent"]);
      expect(await as(mode, B, () => getActiveAgent())).toBeNull();
      expect(await as(mode, B, () => listFunctions(true))).toEqual([]);
      // Positive control.
      expect((await as(mode, COMPANY, () => getActiveAgent()))?.name).toBe("Company agent");
    });

    it("B's writes land on B and cannot switch off or delete the company's agent", async () => {
      await as(mode, B, () => saveAgent({ name: "New", active: true }));
      const rows = H.tables.wa_ai_agents;
      expect(rows.find(r => r.name === "New")?.tenant_id).toBe(B);
      expect(rows.find(r => r.id === "ag-a")?.active).toBe(true);
      await as(mode, B, () => deleteAgent("ag-a"));
      expect(rows.find(r => r.id === "ag-a")).toBeTruthy();
    });
  });
});

// ── Fix 2: tenant secrets name their business (both modes) ──────────────────
describe.each(MODES)("fix 2 — tenant secrets, enforcement %s", (mode) => {
  beforeEach(() => setMode(mode));

  it("the company removing its key does not remove B's", async () => {
    H.tables.tenant_secrets = [
      { tenant_id: COMPANY, key: "LSQ_ACCESS_KEY", value_enc: encryptValue("company-stored") },
      { tenant_id: B, key: "LSQ_ACCESS_KEY", value_enc: encryptValue("b-stored") },
    ];
    await as(mode, COMPANY, () => clearTenantSecret("LSQ_ACCESS_KEY"));
    expect(H.tables.tenant_secrets.map(r => r.tenant_id)).toEqual([B]);
  });

  it("the company never picks up B's saved credential", async () => {
    H.tables.tenant_secrets = [{ tenant_id: B, key: "LSQ_ACCESS_KEY", value_enc: encryptValue("b-stored-lsq") }];
    expect(await as(mode, COMPANY, () => tenantSecret("LSQ_ACCESS_KEY"))).toBe("company-env-lsq");
    clearSecretCache();
    expect(await as(mode, B, () => tenantSecret("LSQ_ACCESS_KEY"))).toBe("b-stored-lsq");
  });

  it("secretStates shows a business only its own keys", async () => {
    H.tables.tenant_secrets = [{ tenant_id: COMPANY, key: "LSQ_SECRET_KEY", value_enc: encryptValue("x"), updated_at: "2026-11-01", updated_by: "a@co" }];
    const b = await as(mode, B, () => secretStates(B));
    expect(b.find(s => s.key === "LSQ_SECRET_KEY")).toMatchObject({ set: false, source: "none", updatedBy: null });
    const co = await as(mode, COMPANY, () => secretStates(COMPANY));
    expect(co.find(s => s.key === "LSQ_SECRET_KEY")).toMatchObject({ set: true, source: "tenant" });
  });
});

describe("fix 2 — saving and refusing (enforcement off)", () => {
  it("B's save is stored as B's and leaves the company's key alone", async () => {
    H.tables.tenant_secrets = [{ tenant_id: COMPANY, key: "LSQ_ACCESS_KEY", value_enc: encryptValue("company-stored") }];
    await as("off", B, () => setTenantSecret("LSQ_ACCESS_KEY", "b-new", "admin@b"));
    const rows = H.tables.tenant_secrets;
    expect(rows).toHaveLength(2);
    expect(rows.find(r => r.tenant_id === B)?.updated_by).toBe("admin@b");
    clearSecretCache();
    expect(await as("off", COMPANY, () => tenantSecret("LSQ_ACCESS_KEY"))).toBe("company-stored");
  });

  it("B removing its key does not remove the company's", async () => {
    H.tables.tenant_secrets = [
      { tenant_id: COMPANY, key: "LSQ_ACCESS_KEY", value_enc: "c" },
      { tenant_id: B, key: "LSQ_ACCESS_KEY", value_enc: "b" },
    ];
    await as("off", B, () => clearTenantSecret("LSQ_ACCESS_KEY"));
    expect(H.tables.tenant_secrets.map(r => r.tenant_id)).toEqual([COMPANY]);
  });

  it("refuses to save or clear when the business is unknown", async () => {
    H.tables.tenant_secrets = [{ tenant_id: COMPANY, key: "LSQ_ACCESS_KEY", value_enc: "c" }];
    await expect(setTenantSecret("LSQ_ACCESS_KEY", "v", "x")).rejects.toThrow(/business/i);
    await expect(clearTenantSecret("LSQ_ACCESS_KEY")).rejects.toThrow(/business/i);
    expect(H.tables.tenant_secrets).toHaveLength(1);
  });
});

// ── Fix 3: API keys listed and revoked by business ──────────────────────────
describe.each(MODES)("fix 3 — API keys, enforcement %s", (mode) => {
  beforeEach(() => {
    setMode(mode);
    H.tables.tenant_api_keys = [
      { id: "k-co", tenant_id: COMPANY, prefix: "mb_live_coco", name: "company", scopes: ["broadcast"], created_at: "2026-11-01", revoked_at: null },
      { id: "k-b", tenant_id: B, prefix: "mb_live_bbbb", name: "b", scopes: ["contacts"], created_at: "2026-11-02", revoked_at: null },
    ];
  });

  it("B lists only B's keys and cannot revoke the company's", async () => {
    expect((await as(mode, B, () => listApiKeys())).map(k => k.id)).toEqual(["k-b"]);
    expect(await as(mode, B, () => revokeApiKey("k-co"))).toBe(false);
    expect(H.tables.tenant_api_keys.find(r => r.id === "k-co")?.revoked_at).toBeNull();
    // Positive controls.
    expect(await as(mode, B, () => revokeApiKey("k-b"))).toBe(true);
    expect((await as(mode, COMPANY, () => listApiKeys())).map(k => k.id)).toEqual(["k-co"]);
  });

  it("refuses with no business at all", async () => {
    if (mode === "on") return;   // a context always names one
    await expect(listApiKeys()).rejects.toThrow(/business/i);
    await expect(revokeApiKey("k-co")).rejects.toThrow(/business/i);
  });
});

// ── Fix 4: keyScoped refuses a suspended / cancelled business's key ─────────
describe("fix 4 — keyScoped and the business's status (enforcement on)", () => {
  beforeEach(() => setMode("on"));
  const run = async () => {
    let ran = false;
    const h = keyScoped("contacts", async (_r: Request) => { ran = true; return new Response("ok"); });
    const res = await h(new Request("https://x/api/contacts"));
    return { ran, status: res.status, body: res.status === 200 ? null : await res.json() };
  };

  it("an active B key works; suspended and cancelled are refused before the handler", async () => {
    H.principal = { tenantId: B, source: "tenant-key", keyId: "k-b" };
    expect(await run()).toMatchObject({ ran: true, status: 200 });
    setStatus(B, "suspended");
    expect(await run()).toMatchObject({ ran: false, status: 403, body: { error: expect.stringMatching(/suspended/i) } });
    setStatus(B, "cancelled");
    expect(await run()).toMatchObject({ ran: false, status: 403, body: { error: expect.stringMatching(/cancelled/i) } });
  });

  it("the company's keys always work", async () => {
    setStatus(COMPANY, "suspended");
    H.principal = { tenantId: COMPANY, source: "platform-env" };
    expect(await run()).toMatchObject({ ran: true, status: 200 });
  });
});

// ── Fix 5: with enforcement off another business does not operate at all ────
describe("fix 5 — fail closed while separation is off", () => {
  it("otherBusinessesAllowed() follows enforcement; the company is never refused", () => {
    setMode("off");
    expect(otherBusinessesAllowed()).toBe(false);
    expect(businessUnavailableReason(B)).toBe(BUSINESS_UNAVAILABLE_MESSAGE);
    expect(businessUnavailableReason(COMPANY)).toBeNull();
    expect(businessUnavailableReason(null)).toBeNull();
    setMode("on");
    expect(otherBusinessesAllowed()).toBe(true);
    expect(businessUnavailableReason(B)).toBeNull();
  });

  it("keyScoped: B's key is refused with the message; the company's key is not", async () => {
    setMode("off");
    let ran = 0;
    const h = keyScoped("broadcast", async (_r: Request) => { ran++; return new Response("ok"); });
    H.principal = { tenantId: B, source: "tenant-key", keyId: "k-b" };
    const res = await h(new Request("https://x/api/broadcast", { method: "POST" }));
    expect(res.status).toBe(403);
    expect((await res.json()).error).toBe(BUSINESS_UNAVAILABLE_MESSAGE);
    expect(ran).toBe(0);
    H.principal = { tenantId: COMPANY, source: "platform-env" };
    expect((await h(new Request("https://x/api/broadcast", { method: "POST" }))).status).toBe(200);
    expect(ran).toBe(1);
  });

  const login = async () => {
    const { POST } = await import("../../app/api/admin/login/route");
    const res = await POST(new Request("https://x/api/admin/login", { method: "POST", body: JSON.stringify({ user: "m@x.test", password: "pw" }) }));
    return { status: res.status, body: await res.json() };
  };

  it("password sign-in: a B member is refused; a company member proceeds to 2FA", async () => {
    setMode("off");
    H.member = { email: "m@b.test", name: "M", role: "admin", tokenVersion: 0, tenantId: B };
    expect(await login()).toEqual({ status: 403, body: { error: BUSINESS_UNAVAILABLE_MESSAGE } });
    H.member = { email: "m@co.test", name: "M", role: "admin", tokenVersion: 0, tenantId: COMPANY };
    expect(await login()).toMatchObject({ status: 200, body: { twoFactor: "verify" } });
    setMode("on");
    H.member = { email: "m@b.test", name: "M", role: "admin", tokenVersion: 0, tenantId: B };
    expect(await login()).toMatchObject({ status: 200, body: { twoFactor: "verify" } });
  });

  it("self-serve signup is closed (and says so) while off; open when on", async () => {
    const signup = await import("../../app/api/signup/route");
    const start = await import("../../app/api/signup/start/route");
    const body = JSON.stringify({ email: "b@b.test", phone: "919000000001", code: "123456" });
    setMode("off");
    expect(await (await signup.GET()).json()).toEqual({ open: false });
    const a = await signup.POST(new Request("https://x/api/signup", { method: "POST", body }));
    const s = await start.POST(new Request("https://x/api/signup/start", { method: "POST", body }));
    expect([a.status, s.status]).toEqual([403, 403]);
    expect((await a.json()).error).toBe(BUSINESS_UNAVAILABLE_MESSAGE);
    expect((await s.json()).error).toBe(BUSINESS_UNAVAILABLE_MESSAGE);
    expect(H.signups).toEqual([]);
    expect(H.otps).toEqual([]);

    setMode("on");
    expect(await (await signup.GET()).json()).toEqual({ open: true });
    expect((await signup.POST(new Request("https://x/api/signup", { method: "POST", body }))).status).toBe(200);
    expect((await start.POST(new Request("https://x/api/signup/start", { method: "POST", body }))).status).toBe(200);
    expect(H.signups).toHaveLength(1);
    expect(H.otps).toEqual(["919000000001"]);
  });
});

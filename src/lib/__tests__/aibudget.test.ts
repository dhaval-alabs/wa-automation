// Mindbird AI for businesses: who pays, what a call cost, and a cap that
// actually stops something (0129).
//
// The failures worth driving:
//   • a business on its own key, or the company, checked against our cap
//   • a business with no key of its own left with no AI (the old behaviour)
//   • a cap that is written but never consulted by genai()
//   • an unapplied migration silently giving every business unmetered AI
//   • a call's cost recorded against the wrong business, model or key
import { describe, it, expect, beforeEach, vi } from "vitest";

const COMPANY = "00000000-0000-0000-0000-000000000001";
const ACME = "22222222-2222-2222-2222-222222222222";

let rpcResult: { data: unknown; error: unknown } = { data: [{ allowed: true, reason: null, used_micros: 1 }], error: null };
let rpcCalls: { fn: string; args: Record<string, unknown> }[] = [];
let rpcThrows = false;
let tenant: string | null = ACME;
let ownKey = "";
let credits: number | null = 1000;
const genCalls: { apiKey: string; params: unknown }[] = [];

vi.mock("../supabase", () => ({
  serviceDb: () => ({
    rpc: async (fn: string, args: Record<string, unknown>) => {
      rpcCalls.push({ fn, args });
      if (rpcThrows) throw new Error("connection reset");
      return fn === "ai_spend_record" ? { data: null, error: null } : rpcResult;
    },
  }),
  db: () => ({}),
}));
vi.mock("../tenantstore", () => ({ currentTenantId: () => tenant, callerTenantId: () => tenant }));
// The company (and no-tenant work) gets the deployment key from tenantSecret;
// any other business gets only what it saved itself.
vi.mock("../tenantsecrets", () => ({
  tenantSecret: async () => (!tenant || tenant === COMPANY ? process.env.GEMINI_API_KEY ?? "" : ownKey),
  readTenantSecret: async () => ({ value: !tenant || tenant === COMPANY ? process.env.GEMINI_API_KEY ?? "" : ownKey, unreadable: false }),
  UnreadableSecretError: class extends Error {},
}));
vi.mock("../planlimits", () => ({ aiCreditsFor: async () => credits }));
vi.mock("@google/genai", () => ({
  GoogleGenAI: class {
    apiKey: string;
    constructor(o: { apiKey: string }) { this.apiKey = o.apiKey; }
    models = {
      generateContent: async (params: unknown) => {
        genCalls.push({ apiKey: this.apiKey, params });
        return { text: "ok", usageMetadata: { promptTokenCount: 5000, cachedContentTokenCount: 2000, candidatesTokenCount: 100, thoughtsTokenCount: 100 } };
      },
      embedContent: async (params: unknown) => { genCalls.push({ apiKey: this.apiKey, params }); return { embeddings: [{ values: [0.1] }] }; },
    };
  },
}));

const spend = () => rpcCalls.filter(c => c.fn === "ai_spend_record");
const checks = () => rpcCalls.filter(c => c.fn === "ai_meter_check");

beforeEach(() => {
  rpcResult = { data: [{ allowed: true, reason: null, used_micros: 1 }], error: null };
  rpcCalls = []; rpcThrows = false; tenant = ACME; ownKey = ""; credits = 1000; genCalls.length = 0;
  process.env.GEMINI_API_KEY = "company-key";
  // Businesses run on the managed key; tests about the missing key delete it.
  process.env.MANAGED_GEMINI_API_KEY = "managed-key";
  delete process.env.AI_PLATFORM_MONTHLY_BUDGET_INR;
  delete process.env.AI_BURST_PER_10_MIN;
  delete process.env.USD_INR_RATE;
  delete process.env.AI_CREDIT_PAISE;
  vi.resetModules();
  vi.restoreAllMocks();
});

describe("whose key a call runs on", () => {
  it("a business with no key of its own gets Mindbird AI on the managed key", async () => {
    process.env.MANAGED_GEMINI_API_KEY = "managed-key";
    const { resolveGeminiKey } = await import("../genai");
    expect(await resolveGeminiKey()).toMatchObject({ keySource: "platform", apiKey: "managed-key" });
  });

  // 9 Dec 2026: MindBird.in's bot ran on the Analytix Labs key because
  // MANAGED_GEMINI_API_KEY was not set. Another business must never spend the
  // company's key: no managed key → no AI for it, and nothing reaches Gemini.
  it("never falls back to the company's key for another business", async () => {
    delete process.env.MANAGED_GEMINI_API_KEY;
    const { resolveGeminiKey, genai } = await import("../genai");
    expect((await resolveGeminiKey()).apiKey).toBe("");
    await expect(genai("reply")).rejects.toThrow(/GEMINI_API_KEY not configured/);
    expect(genCalls).toHaveLength(0);
  });

  it("the company still runs on its own key with no managed key set", async () => {
    delete process.env.MANAGED_GEMINI_API_KEY;
    tenant = COMPANY;
    const { resolveGeminiKey } = await import("../genai");
    expect(await resolveGeminiKey()).toMatchObject({ keySource: "company", apiKey: "company-key" });
  });

  it("Settings tells such a business AI is not available, rather than 'Mindbird AI'", async () => {
    const src = (await import("node:fs")).readFileSync(new URL("../tenantsecrets.ts", import.meta.url), "utf8");
    expect(src).not.toMatch(/MANAGED_GEMINI_API_KEY \|\| process\.env\.GEMINI_API_KEY/);
  });

  it("on a separate Google project once MANAGED_GEMINI_API_KEY is set", async () => {
    process.env.MANAGED_GEMINI_API_KEY = "managed-key";
    const { genai } = await import("../genai");
    await (await genai("reply")).models.generateContent({ model: "gemini-3.5-flash", contents: "hi" });
    expect(genCalls[0].apiKey).toBe("managed-key");
  });

  it("a business that saved its own key uses it, and is never checked against our cap", async () => {
    ownKey = "acme-own-key";
    rpcResult = { data: [{ allowed: false, reason: "allowance", used_micros: 9e9 }], error: null };
    const { genai } = await import("../genai");
    const g = await genai("reply");
    expect(g.keySource).toBe("own");
    await g.models.generateContent({ model: "gemini-3.5-flash", contents: "hi" });
    expect(genCalls[0].apiKey).toBe("acme-own-key");
    expect(checks()).toHaveLength(0);
  });

  it("the company runs on its own key and is never capped", async () => {
    tenant = COMPANY;
    rpcResult = { data: [{ allowed: false, reason: "allowance", used_micros: 9e9 }], error: null };
    const { genai } = await import("../genai");
    expect((await genai("reply")).keySource).toBe("company");
    expect(checks()).toHaveLength(0);
  });

  it("platform work with no tenant is the company's", async () => {
    tenant = null;
    const { genai } = await import("../genai");
    expect((await genai("embed")).keySource).toBe("company");
  });
});

describe("the cap", () => {
  it("refuses once the allowance is spent, with a message a person can act on", async () => {
    rpcResult = { data: [{ allowed: false, reason: "allowance", used_micros: 7_000_000 }], error: null };
    const { genai, AiBudgetError } = await import("../genai");
    const err = await genai("reply").catch(e => e);
    expect(err).toBeInstanceOf(AiBudgetError);
    expect(err.message).toMatch(/used its 1000 AI credits/);
    expect(err.message).toMatch(/your own AI key/);
    expect(genCalls).toHaveLength(0);
  });

  it("lets the call through under the allowance (the control)", async () => {
    const { genai } = await import("../genai");
    await expect(genai("reply")).resolves.toBeTruthy();
  });

  it("checks the allowance as MONEY: credits × credit value, in micro-USD", async () => {
    process.env.USD_INR_RATE = "100";
    process.env.AI_CREDIT_PAISE = "60";
    credits = 1000;                 // 1000 × ₹0.60 = ₹600 = $6 = 6,000,000 micro-USD
    const { checkAiBudget, currentPeriod } = await import("../aibudget");
    await checkAiBudget(ACME, "platform");
    expect(checks()[0].args).toMatchObject({ p_tenant: ACME, p_period: currentPeriod(), p_cost_limit: 6_000_000, p_burst_limit: 300, p_platform_limit: null });
  });

  it("a plan or override with 0 credits means no Mindbird AI, without asking the database", async () => {
    credits = 0;
    const { checkAiBudget } = await import("../aibudget");
    expect(await checkAiBudget(ACME, "platform")).toMatchObject({ allowed: false, reason: "not-included" });
    expect(checks()).toHaveLength(0);
  });

  it("no ceiling (null credits) still passes the burst and platform limits", async () => {
    credits = null;
    process.env.AI_PLATFORM_MONTHLY_BUDGET_INR = "50000";
    process.env.USD_INR_RATE = "100";
    const { checkAiBudget } = await import("../aibudget");
    await checkAiBudget(ACME, "platform");
    expect(checks()[0].args).toMatchObject({ p_cost_limit: null, p_platform_limit: 500_000_000 });
  });

  it("a nonsense burst limit falls back to the default, never to unlimited", async () => {
    for (const bad of ["abc", "-5", "1.5"]) {
      process.env.AI_BURST_PER_10_MIN = bad;
      const { burstLimit } = await import("../aibudget");
      expect(burstLimit(), bad).toBe(300);
    }
    process.env.AI_BURST_PER_10_MIN = "0";
    const { burstLimit } = await import("../aibudget");
    expect(burstLimit()).toBe(0);
  });
});

describe("when the meter cannot run", () => {
  it("fails CLOSED when 0129 is not applied: otherwise every business gets unmetered AI", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    rpcResult = { data: null, error: { code: "PGRST202", message: "Could not find the function public.ai_meter_check" } };
    const { checkAiBudget } = await import("../aibudget");
    expect(await checkAiBudget(ACME, "platform")).toMatchObject({ allowed: false, reason: "meter-missing" });
  });

  it("fails OPEN on a transient database error, and says so", async () => {
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    rpcResult = { data: null, error: { code: "57014", message: "canceling statement due to statement timeout" } };
    const { checkAiBudget } = await import("../aibudget");
    expect((await checkAiBudget(ACME, "platform")).allowed).toBe(true);
    expect(err).toHaveBeenCalled();
  });

  it("fails OPEN when the meter throws", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    rpcThrows = true;
    const { checkAiBudget } = await import("../aibudget");
    expect((await checkAiBudget(ACME, "platform")).allowed).toBe(true);
  });
});

describe("what every call cost is recorded", () => {
  it("against the business, the model, the purpose and whose key, priced from Google's token counts", async () => {
    const { genai } = await import("../genai");
    await (await genai("reply")).models.generateContent({ model: "gemini-3.5-flash", contents: "hi" });
    await new Promise(r => setTimeout(r, 0));
    expect(spend()).toHaveLength(1);
    // 3000 plain × 1.50 + 2000 cached × 0.15 + 200 out × 9.00 = 4500 + 300 + 1800
    expect(spend()[0].args).toMatchObject({
      p_tenant: ACME, p_provider: "google", p_model: "gemini-3.5-flash", p_purpose: "reply", p_key_source: "platform",
      p_input: 5000, p_cached: 2000, p_output: 200, p_cost: 6600,
    });
  });

  it("the company's and own-key calls are recorded too, under their own key source", async () => {
    tenant = COMPANY;
    let { genai } = await import("../genai");
    await (await genai("brief")).models.generateContent({ model: "gemini-2.5-flash-lite", contents: "x" });
    tenant = ACME; ownKey = "acme-own-key"; vi.resetModules();
    ({ genai } = await import("../genai"));
    await (await genai("reply")).models.generateContent({ model: "gemini-3.5-flash", contents: "x" });
    await new Promise(r => setTimeout(r, 0));
    expect(spend().map(c => [c.args.p_tenant, c.args.p_key_source])).toEqual([[COMPANY, "company"], [ACME, "own"]]);
  });

  it("an embedding is recorded from an estimate of its text", async () => {
    const { genai } = await import("../genai");
    await (await genai("embed")).models.embedContent({ model: "gemini-embedding-001", contents: ["x".repeat(400)] });
    await new Promise(r => setTimeout(r, 0));
    expect(spend()[0].args).toMatchObject({ p_purpose: "embed", p_input: 100, p_output: 0, p_cost: 15 });
  });

  it("a failed ledger write never fails the call", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    rpcThrows = true;
    tenant = COMPANY;   // no budget check, so only the ledger write throws
    const { genai } = await import("../genai");
    await expect((await genai("reply")).models.generateContent({ model: "gemini-3.5-flash", contents: "x" })).resolves.toMatchObject({ text: "ok" });
  });
});

describe("every Gemini call site says what it is spending on", () => {
  it("no bare genai() anywhere in the app", async () => {
    const { readFileSync, readdirSync, statSync } = await import("node:fs");
    const { join } = await import("node:path");
    const root = join(process.cwd(), "src");
    const offenders: string[] = [];
    const walk = (d: string) => {
      for (const e of readdirSync(d)) {
        const p = join(d, e);
        if (e === "__tests__" || e === "node_modules") continue;
        if (statSync(p).isDirectory()) walk(p);
        else if (/\.(ts|tsx)$/.test(e) && /await genai\(\)/.test(readFileSync(p, "utf8"))) offenders.push(p);
      }
    };
    walk(root);
    expect(offenders).toEqual([]);
  });
});

describe("the period", () => {
  it("is the calendar month in UTC, so it does not shift with the host", async () => {
    const { currentPeriod, currentDay } = await import("../aibudget");
    expect(currentPeriod(new Date("2026-03-09T23:30:00Z"))).toBe("2026-03");
    expect(currentPeriod(new Date("2027-01-01T00:00:01Z"))).toBe("2027-01");
    expect(currentDay(new Date("2026-12-31T23:59:59Z"))).toBe("2026-12-31");
  });
});

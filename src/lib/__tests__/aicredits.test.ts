// Pricing a call, the monthly allowance, and the owner's spend report (0129).
import { describe, it, expect, afterEach, vi } from "vitest";
import { readFileSync } from "node:fs";
import { costMicros, usageFromGemini, estimateEmbedUsage, priceFor, creditsFor, allowanceMicros, usdInrRate, creditPaise, microsToPaise } from "../aipricing";
import { effectiveAiCredits, INBOX_AI_CREDITS } from "../planlimits";
import { summariseAiSpend, daysOf, type SpendRow } from "../aispend";
import type { RevTenant } from "../revenue";

const read = (p: string) => readFileSync(`${process.cwd()}/${p}`, "utf8");
const COMPANY = "00000000-0000-0000-0000-000000000001";
const ACME = "22222222-2222-2222-2222-222222222222";
const BETA = "33333333-3333-3333-3333-333333333333";

afterEach(() => vi.unstubAllEnvs());

describe("pricing a call", () => {
  it("reads Google's token counts: cached and audio are parts of input, thinking is output", () => {
    const u = usageFromGemini({
      promptTokenCount: 5000, cachedContentTokenCount: 2000, candidatesTokenCount: 120, thoughtsTokenCount: 300,
      toolUsePromptTokenCount: 50, promptTokensDetails: [{ modality: "TEXT", tokenCount: 4000 }, { modality: "AUDIO", tokenCount: 1000 }],
    });
    expect(u).toEqual({ inputTokens: 5050, cachedTokens: 2000, audioTokens: 1000, outputTokens: 420 });
  });

  it("no usage metadata is zero, never NaN", () => {
    expect(usageFromGemini(undefined)).toEqual({ inputTokens: 0, cachedTokens: 0, audioTokens: 0, outputTokens: 0 });
    expect(usageFromGemini({ promptTokenCount: "lots" })).toMatchObject({ inputTokens: 0 });
  });

  it("prices each kind of token at its own rate, rounded up", () => {
    // 3.5 Flash: 2000 plain × 1.50 + 2000 cached × 0.15 + 1000 audio × 3.00 + 400 out × 9.00
    expect(costMicros("gemini-3.5-flash", { inputTokens: 5000, cachedTokens: 2000, audioTokens: 1000, outputTokens: 400 }))
      .toBe(3000 + 300 + 3000 + 3600);
    expect(costMicros("gemini-2.5-flash-lite", { inputTokens: 1, cachedTokens: 0, audioTokens: 0, outputTokens: 0 })).toBe(1);
  });

  it("a typical tuned reply on 3.5 Flash is about ₹0.5, matching the plan's estimate", () => {
    const micros = costMicros("gemini-3.5-flash", { inputTokens: 3800, cachedTokens: 2000, audioTokens: 0, outputTokens: 200 });
    const paise = microsToPaise(micros, 93.5);
    expect(paise).toBeGreaterThan(40);
    expect(paise).toBeLessThan(70);
  });

  it("an unknown model is priced as the most expensive known one, never as free", () => {
    expect(priceFor("gemini-9-ultra")).toMatchObject({ known: false, price: priceFor("gemini-3.5-flash").price });
    expect(costMicros("gemini-9-ultra", { inputTokens: 1000, cachedTokens: 0, audioTokens: 0, outputTokens: 0 })).toBe(1500);
  });

  it("every model the app may call has a price", async () => {
    const { ALLOWED_CHAT_MODELS, ALLOWED_EMBED_MODELS } = await import("../model-allowlist");
    for (const m of [...ALLOWED_CHAT_MODELS, ...ALLOWED_EMBED_MODELS]) expect(priceFor(m).known, m).toBe(true);
  });

  it("estimates an embedding at about 4 characters a token", () => {
    expect(estimateEmbedUsage(["abcd".repeat(10), { parts: [{ text: "abcd" }] }]).inputTokens).toBe(11);
  });
});

describe("rupees and credits", () => {
  it("defaults: ₹93.5 a dollar, ₹0.60 a credit; nonsense falls back rather than going free or infinite", () => {
    expect(usdInrRate()).toBe(93.5);
    expect(creditPaise()).toBe(60);
    for (const bad of ["0", "-1", "abc", "5000"]) {
      vi.stubEnv("USD_INR_RATE", bad); vi.stubEnv("AI_CREDIT_PAISE", bad);
      expect(usdInrRate(), bad).toBe(93.5);
      expect(creditPaise(), bad).toBe(60);
    }
  });

  it("an allowance converts to a cost ceiling and back", () => {
    const ceiling = allowanceMicros(1000, 100, 60)!;   // ₹600 at ₹100/$ = $6
    expect(ceiling).toBe(6_000_000);
    expect(creditsFor(ceiling, 100, 60)).toBe(1000);
    expect(allowanceMicros(null)).toBeNull();
  });
});

describe("the monthly allowance", () => {
  const base = { tenantId: ACME, planKnown: true, now: Date.parse("2026-11-23T00:00:00Z") };

  it("comes from the plan, plus active AI packs", () => {
    expect(effectiveAiCredits({ ...base, planCredits: 3000 })).toBe(3000);
    expect(effectiveAiCredits({ ...base, planCredits: 3000, addons: [
      { ai_credits: 5000, quantity: 1, starts_at: null, ends_at: null },
      { ai_credits: 1000, quantity: 2, starts_at: null, ends_at: null },
      { ai_credits: 15000, quantity: 1, starts_at: null, ends_at: "2026-11-01T00:00:00Z" },   // ended
      { ai_credits: 15000, quantity: 1, starts_at: "2026-12-01T00:00:00Z", ends_at: null },   // not started
    ] })).toBe(3000 + 5000 + 2000);
  });

  it("no plan, or a plan we cannot read, gets the small Inbox allowance: never unlimited", () => {
    expect(effectiveAiCredits({ ...base, planKnown: false, planCredits: undefined })).toBe(INBOX_AI_CREDITS);
    expect(effectiveAiCredits({ ...base, planCredits: undefined })).toBe(INBOX_AI_CREDITS);
  });

  it("an owner override wins: a number, 0 to switch Mindbird AI off, or null for no ceiling", () => {
    expect(effectiveAiCredits({ ...base, planCredits: 3000, override: { ai_credits_month: 0 } })).toBe(0);
    expect(effectiveAiCredits({ ...base, planCredits: 3000, override: { ai_credits_month: 20000 } })).toBe(20000);
    expect(effectiveAiCredits({ ...base, planCredits: 3000, override: { ai_credits_month: null } })).toBeNull();
    expect(effectiveAiCredits({ ...base, planCredits: 3000, override: { ai_credits_month: -5 } })).toBe(3000);
  });

  it("the company has no ceiling", () => {
    expect(effectiveAiCredits({ ...base, tenantId: COMPANY, planCredits: 0 })).toBeNull();
  });
});

describe("the owner's spend report", () => {
  const t = (id: string, name: string, plan: string | null, status: RevTenant["status"]): RevTenant =>
    ({ id, name, plan, status, createdAt: "2026-10-01T00:00:00Z", trialEndsAt: null, renewsAt: null, deletedAt: null });
  const row = (tenant_id: string, key_source: SpendRow["key_source"], cost: number, day = "2026-11-05", purpose = "reply"): SpendRow =>
    ({ tenant_id, day, provider: "google", model: "gemini-3.5-flash", purpose, key_source, calls: 10, input_tokens: 1000, cached_tokens: 0, output_tokens: 100, cost_micros: cost });

  const report = summariseAiSpend({
    period: "2026-11",
    rows: [
      row(ACME, "platform", 10_000_000),                  // $10 → ₹1,000
      row(ACME, "platform", 2_000_000, "2026-11-06", "embed"),
      row(COMPANY, "company", 30_000_000),                // ₹3,000, ours but not sold
      row(BETA, "own", 5_000_000),                        // their bill
    ],
    tenants: [t(COMPANY, "AnalytixLabs", null, "active"), t(ACME, "Acme", "scale", "active"), t(BETA, "Beta", "growth", "trialing")],
    plans: [{ tier: "scale", name: "Scale", basePricePaise: 799900 }, { tier: "growth", name: "Growth", basePricePaise: 299900 }],
    addons: [
      { tenant_id: ACME, kind: "ai", price_monthly_paise: 119900, quantity: 1, starts_at: null, ends_at: null },
      { tenant_id: ACME, kind: "storage", price_monthly_paise: 24900, quantity: 1, starts_at: null, ends_at: null },
      { tenant_id: BETA, kind: "ai", price_monthly_paise: 499900, quantity: 1, starts_at: null, ends_at: null },  // trialing: not revenue
    ],
    allowances: new Map([[COMPANY, null], [ACME, 4000], [BETA, 1000]]),
    ownKeyTenants: new Set([BETA]),
    rate: 100, perCredit: 60, at: Date.parse("2026-11-23T00:00:00Z"),
  });

  it("our cost = businesses on Mindbird AI + the company; own keys are never ours", () => {
    expect(report.totals.managedCostPaise).toBe(120_000);
    expect(report.totals.companyCostPaise).toBe(300_000);
    expect(report.totals.ourCostPaise).toBe(420_000);
    expect(report.totals.ownKeyCostPaise).toBe(50_000);
  });

  it("AI revenue is AI packs of paying businesses; margin is that minus their AI cost", () => {
    expect(report.totals.aiPackRevenuePaise).toBe(119_900);
    expect(report.totals.aiMarginPaise).toBe(119_900 - 120_000);
    const acme = report.tenants.find(x => x.id === ACME)!;
    expect(acme).toMatchObject({ mode: "managed", usedCredits: 2000, allowanceCredits: 4000, subscriptionPaise: 799900 + 119900 + 24900 });
    expect(acme.costSharePct).toBe(Math.round((120_000 / (799900 + 119900 + 24900)) * 1000) / 10);
  });

  it("each business is labelled by whose AI it runs on", () => {
    expect(Object.fromEntries(report.tenants.map(x => [x.name, x.mode]))).toEqual({ AnalytixLabs: "company", Acme: "managed", Beta: "own" });
    expect(report.tenants.find(x => x.id === BETA)!.subscriptionPaise).toBe(0);   // trialing pays nothing yet
  });

  it("breaks cost down by day, model and feature", () => {
    expect(report.byDay).toHaveLength(30);
    expect(report.byDay.find(d => d.day === "2026-11-05")).toMatchObject({ managedPaise: 100_000, companyPaise: 300_000, ownPaise: 50_000 });
    expect(report.byPurpose.map(p => p.purpose)).toEqual(["reply", "embed"]);
    expect(report.byModel[0]).toMatchObject({ model: "gemini-3.5-flash", calls: 40 });
  });

  it("days of a month, including February", () => {
    expect(daysOf("2027-02")).toHaveLength(28);
    expect(daysOf("2028-02").at(-1)).toBe("2028-02-29");
  });
});

describe("wiring", () => {
  it("migration 0129: plan credits, AI packs, the ledger with row-level security, and the two meter functions", () => {
    const sql = read("supabase/migrations/0129_ai_credits.sql");
    expect(sql).toContain("alter table wa_plans add column if not exists ai_credits_month");
    expect(sql).toMatch(/'ai_1k',.*'ai', 1000,\s+119900/);
    expect(sql).toContain("create table if not exists wa_ai_spend");
    expect(sql).toContain("alter table wa_ai_spend enable row level security");
    expect(sql).toContain("for update;");   // the check holds the row while it decides
    expect(sql).toContain("if p_key_source = 'platform' then");   // only our key counts against the allowance
    expect(sql).toContain("grant execute on function ai_meter_check(uuid, text, bigint, int, bigint) to service_role");
  });

  it("the owner API re-checks the owner, and the page is in the owner nav", () => {
    expect(read("src/app/api/owner/ai-spend/route.ts")).toContain("if (!(await isPlatformOwner()))");
    expect(read("src/app/admin/owner/_shell.tsx")).toContain('{ href: "/admin/owner/ai", label: "AI spend"');
  });

  it("the spend report reads only the NAME of a saved key, never its value", () => {
    const src = read("src/lib/aispend.ts");
    expect(src).toContain('from("tenant_secrets").select("tenant_id").eq("key", "GEMINI_API_KEY")');
    expect(src).not.toContain("value_enc");
  });

  it("an over-allowance error is not retried as if Google were busy", () => {
    expect(read("src/lib/llm.ts")).toContain("if ((err as { overBudget?: boolean } | null)?.overBudget) throw err;");
  });
});

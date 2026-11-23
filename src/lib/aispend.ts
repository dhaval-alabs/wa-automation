// The owner's AI spend view: what AI cost us, per business and overall, and
// what we collect for it.
//
// ── Three kinds of AI cost, never added together blindly ────────────────────
//
//   managed  Mindbird's Gemini key, used by businesses inside their AI
//            credits. Our cost, recovered through plans and AI packs.
//   company  the company's own tenant (and platform work with no tenant).
//            Our cost, but not a cost of selling AI to anyone.
//   own key  a business on its own key. Their provider bills THEM; shown as
//            what it would have cost on ours, never counted as our cost.
//
// ── Revenue ─────────────────────────────────────────────────────────────────
//
// At LIST price, like the Revenue screen, because nothing is invoiced yet:
//   AI pack revenue  — active AI packs × their monthly price: money that exists
//                      only because of AI, set directly against managed cost.
//   subscription     — plan + every add-on, for paying businesses (revenue.ts
//                      decides who is paying, so the two screens agree).
// "AI margin" = AI pack revenue − managed cost. The share of subscription the
// AI eats is shown beside it, because included credits are paid for by the
// plan price, not by packs.
//
// Pure maths in summariseAiSpend (tested); loadAiSpend does the reading.

import { serviceDb } from "./supabase";
import { listTenants, COMPANY_TENANT_ID } from "./tenant";
import { listPlans } from "./ownerplans";
import { isPaying, tenantMrrPaise, type RevPlan, type RevTenant } from "./revenue";
import { pageAll } from "./pagedselect";
import { aiCreditsFor } from "./planlimits";
import { creditPaise, creditsFor, microsToPaise, usdInrRate } from "./aipricing";

export interface SpendRow {
  tenant_id: string;
  day: string;
  provider: string;
  model: string;
  purpose: string;
  key_source: "platform" | "own" | "company";
  calls: number;
  input_tokens: number;
  cached_tokens: number;
  output_tokens: number;
  cost_micros: number;
}

export interface AddonLine { tenant_id: string; kind: string; price_monthly_paise: number | null; quantity: number; starts_at: string | null; ends_at: string | null }

export interface TenantAi {
  id: string;
  name: string;
  plan: string | null;
  status: string;
  mode: "managed" | "own" | "company";
  allowanceCredits: number | null;
  usedCredits: number;
  calls: number;
  managedCostPaise: number;
  ownKeyCostPaise: number;
  companyCostPaise: number;
  aiPackRevenuePaise: number;
  subscriptionPaise: number;
  /** AI pack revenue − managed cost. */
  aiMarginPaise: number;
  /** Managed cost as a share of everything this business pays. null when it pays nothing. */
  costSharePct: number | null;
}

export interface AiSpendReport {
  period: string;
  rate: number;
  creditPaise: number;
  totals: {
    ourCostPaise: number;
    managedCostPaise: number;
    companyCostPaise: number;
    ownKeyCostPaise: number;
    aiPackRevenuePaise: number;
    subscriptionPaise: number;
    aiMarginPaise: number;
    calls: number;
    inputTokens: number;
    outputTokens: number;
  };
  tenants: TenantAi[];
  byModel: { model: string; provider: string; calls: number; costPaise: number; inputTokens: number; outputTokens: number }[];
  byPurpose: { purpose: string; calls: number; costPaise: number }[];
  byDay: { day: string; managedPaise: number; companyPaise: number; ownPaise: number }[];
}

const ACTIVE = (a: { starts_at: string | null; ends_at: string | null }, at: number) =>
  (!a.starts_at || Date.parse(a.starts_at) <= at) && (!a.ends_at || Date.parse(a.ends_at) > at);

/** Days of 'YYYY-MM' in UTC. */
export function daysOf(period: string): string[] {
  const [y, m] = period.split("-").map(Number);
  const n = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return Array.from({ length: n }, (_, i) => `${period}-${String(i + 1).padStart(2, "0")}`);
}

export function summariseAiSpend(input: {
  period: string;
  rows: SpendRow[];
  tenants: RevTenant[];
  plans: RevPlan[];
  addons: AddonLine[];
  allowances: Map<string, number | null>;
  ownKeyTenants: Set<string>;
  rate?: number;
  perCredit?: number;
  /** The moment add-ons are judged active at. Defaults to now. */
  at?: number;
}): AiSpendReport {
  const rate = input.rate ?? usdInrRate();
  const perCredit = input.perCredit ?? creditPaise();
  const at = input.at ?? Date.now();
  const paise = (micros: number) => microsToPaise(micros, rate);
  const planByTier = new Map(input.plans.map(p => [p.tier, p]));

  type Acc = { calls: number; managed: number; own: number; company: number };
  const perTenant = new Map<string, Acc>();
  const byModel = new Map<string, { model: string; provider: string; calls: number; micros: number; inputTokens: number; outputTokens: number }>();
  const byPurpose = new Map<string, { purpose: string; calls: number; micros: number }>();
  const byDay = new Map(daysOf(input.period).map(d => [d, { day: d, managed: 0, company: 0, own: 0 }]));
  let calls = 0, inputTokens = 0, outputTokens = 0;

  for (const r of input.rows) {
    const c = Number(r.cost_micros) || 0;
    const acc = perTenant.get(r.tenant_id) ?? { calls: 0, managed: 0, own: 0, company: 0 };
    acc.calls += Number(r.calls) || 0;
    const bucket = r.key_source === "platform" ? "managed" : r.key_source === "own" ? "own" : "company";
    acc[bucket] += c;
    perTenant.set(r.tenant_id, acc);

    const mk = `${r.provider}:${r.model}`;
    const m = byModel.get(mk) ?? { model: r.model, provider: r.provider, calls: 0, micros: 0, inputTokens: 0, outputTokens: 0 };
    m.calls += Number(r.calls) || 0; m.micros += c; m.inputTokens += Number(r.input_tokens) || 0; m.outputTokens += Number(r.output_tokens) || 0;
    byModel.set(mk, m);

    const p = byPurpose.get(r.purpose) ?? { purpose: r.purpose, calls: 0, micros: 0 };
    p.calls += Number(r.calls) || 0; p.micros += c;
    byPurpose.set(r.purpose, p);

    const d = byDay.get(String(r.day).slice(0, 10));
    if (d) d[bucket] += c;

    calls += Number(r.calls) || 0;
    inputTokens += Number(r.input_tokens) || 0;
    outputTokens += Number(r.output_tokens) || 0;
  }

  const tenants: TenantAi[] = input.tenants.filter(t => !t.deletedAt || perTenant.has(t.id)).map((t): TenantAi => {
    const acc = perTenant.get(t.id) ?? { calls: 0, managed: 0, own: 0, company: 0 };
    const lines = input.addons.filter(a => a.tenant_id === t.id && ACTIVE(a, at));
    const paying = isPaying(t);
    const addonPaise = (kind?: string) => lines
      .filter(a => !kind || a.kind === kind)
      .reduce((s, a) => s + (Number(a.price_monthly_paise) || 0) * Math.max(1, Number(a.quantity) || 1), 0);
    const aiPackRevenuePaise = paying ? addonPaise("ai") : 0;
    const subscriptionPaise = paying ? tenantMrrPaise(t, planByTier) + addonPaise() : 0;
    const managedCostPaise = paise(acc.managed);
    return {
      id: t.id, name: t.name, plan: t.plan, status: t.status,
      mode: t.id === COMPANY_TENANT_ID ? "company" : input.ownKeyTenants.has(t.id) ? "own" : "managed",
      allowanceCredits: input.allowances.has(t.id) ? input.allowances.get(t.id)! : null,
      usedCredits: creditsFor(acc.managed, rate, perCredit),
      calls: acc.calls,
      managedCostPaise,
      ownKeyCostPaise: paise(acc.own),
      companyCostPaise: paise(acc.company),
      aiPackRevenuePaise,
      subscriptionPaise,
      aiMarginPaise: aiPackRevenuePaise - managedCostPaise,
      costSharePct: subscriptionPaise > 0 ? Math.round((managedCostPaise / subscriptionPaise) * 1000) / 10 : null,
    };
  }).sort((a, b) => (b.managedCostPaise + b.companyCostPaise + b.ownKeyCostPaise) - (a.managedCostPaise + a.companyCostPaise + a.ownKeyCostPaise));

  const sum = (f: (t: TenantAi) => number) => tenants.reduce((s, t) => s + f(t), 0);
  // Spend recorded against a business no longer in the register still counts.
  const orphan = [...perTenant.entries()].filter(([id]) => !tenants.some(t => t.id === id));
  const orphanManaged = orphan.reduce((s, [, a]) => s + paise(a.managed), 0);
  const orphanCompany = orphan.reduce((s, [, a]) => s + paise(a.company), 0);
  const orphanOwn = orphan.reduce((s, [, a]) => s + paise(a.own), 0);

  const managedCostPaise = sum(t => t.managedCostPaise) + orphanManaged;
  const companyCostPaise = sum(t => t.companyCostPaise) + orphanCompany;
  const aiPackRevenuePaise = sum(t => t.aiPackRevenuePaise);

  return {
    period: input.period,
    rate,
    creditPaise: perCredit,
    totals: {
      ourCostPaise: managedCostPaise + companyCostPaise,
      managedCostPaise,
      companyCostPaise,
      ownKeyCostPaise: sum(t => t.ownKeyCostPaise) + orphanOwn,
      aiPackRevenuePaise,
      subscriptionPaise: sum(t => t.subscriptionPaise),
      aiMarginPaise: aiPackRevenuePaise - managedCostPaise,
      calls, inputTokens, outputTokens,
    },
    tenants,
    byModel: [...byModel.values()].map(m => ({ model: m.model, provider: m.provider, calls: m.calls, costPaise: paise(m.micros), inputTokens: m.inputTokens, outputTokens: m.outputTokens }))
      .sort((a, b) => b.costPaise - a.costPaise),
    byPurpose: [...byPurpose.values()].map(p => ({ purpose: p.purpose, calls: p.calls, costPaise: paise(p.micros) }))
      .sort((a, b) => b.costPaise - a.costPaise),
    byDay: [...byDay.values()].map(d => ({ day: d.day, managedPaise: paise(d.managed), companyPaise: paise(d.company), ownPaise: paise(d.own) })),
  };
}

const TABLE_MISSING = new Set(["42P01", "PGRST205"]);

/** Reads everything for one month and summarises it. `ready` is false until 0129 is applied. */
export async function loadAiSpend(period: string): Promise<AiSpendReport & { ready: boolean }> {
  const db = serviceDb();
  const days = daysOf(period);
  let ready = true;
  let rows: SpendRow[] = [];
  try {
    rows = await pageAll<SpendRow>(
      () => db.from("wa_ai_spend")
        .select("tenant_id, day, provider, model, purpose, key_source, calls, input_tokens, cached_tokens, output_tokens, cost_micros")
        .gte("day", days[0]).lte("day", days[days.length - 1])
        .order("tenant_id").order("day").order("model").order("purpose").order("key_source").order("provider") as never,
      { label: "ai_spend" },
    );
  } catch (e) {
    const code = (e as { code?: string })?.code;
    if (code && TABLE_MISSING.has(code)) ready = false;
    else throw e;
  }

  const [tenants, catalogue] = await Promise.all([listTenants(), listPlans()]);
  const revTenants: RevTenant[] = tenants.map(t => ({
    id: t.id, name: t.name, status: t.status, plan: t.plan,
    createdAt: t.createdAt, trialEndsAt: t.trialEndsAt, renewsAt: t.renewsAt, deletedAt: t.deletedAt,
  }));
  const plans: RevPlan[] = catalogue.plans.map(p => ({ tier: p.tier, name: p.name, basePricePaise: p.basePricePaise }));

  let addons: AddonLine[] = [];
  {
    const { data, error } = await db.from("wa_tenant_addons")
      .select("tenant_id, quantity, starts_at, ends_at, wa_addons(kind, price_monthly_paise)");
    if (!error) {
      addons = (data ?? []).flatMap(r => {
        const embed = (r as unknown as { wa_addons?: unknown }).wa_addons;
        const a = (Array.isArray(embed) ? embed[0] : embed) as { kind?: string; price_monthly_paise?: number | null } | null | undefined;
        if (!a) return [];
        const row = r as { tenant_id: string; quantity?: number; starts_at?: string | null; ends_at?: string | null };
        return [{ tenant_id: row.tenant_id, kind: String(a.kind ?? ""), price_monthly_paise: a.price_monthly_paise ?? null,
          quantity: Number(row.quantity ?? 1), starts_at: row.starts_at ?? null, ends_at: row.ends_at ?? null }];
      });
    }
  }

  // Who saved their own Gemini key. Only the key NAME is read, never a value.
  const ownKeyTenants = new Set<string>();
  {
    const { data } = await db.from("tenant_secrets").select("tenant_id").eq("key", "GEMINI_API_KEY");
    for (const r of (data ?? []) as { tenant_id: string }[]) ownKeyTenants.add(r.tenant_id);
  }

  const allowances = new Map<string, number | null>();
  await Promise.all(tenants.map(async t => { allowances.set(t.id, await aiCreditsFor(t.id)); }));

  return { ...summariseAiSpend({ period, rows, tenants: revTenants, plans, addons, allowances, ownKeyTenants }), ready };
}

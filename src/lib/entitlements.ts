// What a business may use: features, seats, WhatsApp numbers, flows, event rules.
//
// The plan decides (wa_plans, 0124/0126), plus seat and number add-ons. The
// feature lists are defined HERE, in code, and mirrored in the migration's
// features arrays; a test pins the two together.
//
// Deliberate rules:
// - The company tenant (our own account) has everything, unlimited.
// - A business on trial (tenants.status = 'trialing') gets the trial set:
//   Growth plus Scale's extras except AI-agent access, 10 seats, 2 numbers.
// - A business with no plan, or one we cannot read, gets INBOX: fail closed.
// - Gates stop CREATING and SENDING through a feature. Reading what a business
//   already has, and deleting it, is never blocked: after a downgrade they can
//   still see and tidy up their data.
// - Customer messages are never blocked by any of this.

import { serviceDb } from "./supabase";
import { COMPANY_TENANT_ID } from "./tenant";

export const FEATURES = [
  "broadcast_insights", "api", "drips", "rules", "ai_followups", "ai_assist", "per_number_ai",
  "links", "ads", "comment_rules", "catalog", "integrations",
  "lead_scoring", "voice", "teams", "audit", "mcp",
] as const;
export type Feature = typeof FEATURES[number];

const GROWTH_FEATURES: Feature[] = [
  "broadcast_insights", "api", "drips", "rules", "ai_followups", "ai_assist", "per_number_ai",
  "links", "ads", "comment_rules", "catalog", "integrations",
];
const SCALE_FEATURES: Feature[] = [...GROWTH_FEATURES, "lead_scoring", "voice", "teams", "audit", "mcp"];
const TRIAL_FEATURES: Feature[] = SCALE_FEATURES.filter(f => f !== "mcp");

export const PLAN_FEATURES: Record<string, Feature[]> = {
  inbox: [], growth: GROWTH_FEATURES, scale: SCALE_FEATURES, enterprise: SCALE_FEATURES,
};

/** Who sells it: the first plan that includes a feature, for upgrade messages. */
export const FEATURE_PLAN: Record<Feature, "Growth" | "Scale"> = Object.fromEntries(
  FEATURES.map(f => [f, GROWTH_FEATURES.includes(f) ? "Growth" : "Scale"]),
) as Record<Feature, "Growth" | "Scale">;

export const FEATURE_LABEL: Record<Feature, string> = {
  broadcast_insights: "Broadcast read, click and reply rates", api: "The API, webhooks and OTP service",
  drips: "Drip sequences, WhatsApp forms and lead welcome", rules: "Event-driven rules",
  ai_followups: "AI follow-ups", ai_assist: "AI brief, Ask your data and the daily digest",
  per_number_ai: "A different AI persona per number", links: "Tracked links and QR codes",
  ads: "Click-to-WhatsApp ad reporting", comment_rules: "Comment rules", catalog: "The product catalog",
  integrations: "CRM and app integrations", lead_scoring: "Lead scoring and stage drips",
  voice: "Voice-note transcription", teams: "Teams and team progress", audit: "The activity log",
  mcp: "AI-agent (MCP) access",
};

export interface Entitlements {
  tier: string | null;
  source: "company" | "trial" | "plan" | "default";
  features: ReadonlySet<Feature>;
  seats: number | null;     // null = unlimited
  numbers: number | null;
  flows: number | null;
  rules: number | null;
  trialRecipientCap: number | null;
}

export const TRIAL_RECIPIENT_CAP = 200;

const INBOX = { included_seats: 6, max_numbers: 1, max_flows: 2, max_rules: 0 };
const TRIAL = { seats: 10, numbers: 2, flows: 25, rules: 10 };

interface PlanCounts { included_seats: number | null; max_numbers: number | null; max_flows: number | null; max_rules: number | null }
interface CountGrant { kind: string; plan_tier: string | null; quantity: number; starts_at: string | null; ends_at: string | null }

export function computeEntitlements(input: {
  tenantId: string; status?: string | null; tier?: string | null; plan?: PlanCounts | null; grants?: CountGrant[]; now?: number;
}): Entitlements {
  if (input.tenantId === COMPANY_TENANT_ID) {
    return { tier: input.tier ?? null, source: "company", features: new Set(FEATURES), seats: null, numbers: null, flows: null, rules: null, trialRecipientCap: null };
  }
  const now = input.now ?? Date.now();
  const extra = (kind: string, tier: string | null) => (input.grants ?? [])
    .filter(g => g.kind === kind && (!g.plan_tier || g.plan_tier === tier)
      && (!g.starts_at || Date.parse(g.starts_at) <= now) && (!g.ends_at || Date.parse(g.ends_at) > now))
    .reduce((n, g) => n + Math.max(1, Math.min(100, Math.floor(g.quantity || 1))), 0);

  if (input.status === "trialing") {
    return {
      tier: input.tier ?? null, source: "trial", features: new Set(TRIAL_FEATURES),
      seats: TRIAL.seats + extra("seat", input.tier ?? null), numbers: TRIAL.numbers + extra("number", input.tier ?? null),
      flows: TRIAL.flows, rules: TRIAL.rules, trialRecipientCap: TRIAL_RECIPIENT_CAP,
    };
  }
  const tier = input.plan && input.tier && PLAN_FEATURES[input.tier] ? input.tier : "inbox";
  const p = input.plan && tier === input.tier ? input.plan : INBOX;
  const add = (base: number | null, n: number) => (base === null ? null : base + n);
  return {
    tier, source: tier === input.tier ? "plan" : "default", features: new Set(PLAN_FEATURES[tier]),
    seats: add(p.included_seats, extra("seat", tier)), numbers: add(p.max_numbers, extra("number", tier)),
    flows: p.max_flows, rules: p.max_rules, trialRecipientCap: null,
  };
}

const TTL_MS = 60_000;
const cache = new Map<string, { at: number; ent: Entitlements }>();

/** Never throws: a read failure gives Inbox (or the company's full set). */
export async function entitlementsFor(tenantId: string): Promise<Entitlements> {
  const hit = cache.get(tenantId);
  if (hit && Date.now() - hit.at < TTL_MS) return hit.ent;
  let status: string | null = null, tier: string | null = null, plan: PlanCounts | null = null, grants: CountGrant[] = [];
  try {
    const db = serviceDb();
    const { data: t } = await db.from("tenants").select("status, plan").eq("id", tenantId).maybeSingle();
    status = (t?.status as string | null) ?? null; tier = (t?.plan as string | null) ?? null;
    if (tier) {
      const { data: p } = await db.from("wa_plans").select("included_seats, max_numbers, max_flows, max_rules").eq("tier", tier).maybeSingle();
      plan = (p as PlanCounts | null) ?? null;
    }
    const { data: rows } = await db.from("wa_tenant_addons")
      .select("quantity, starts_at, ends_at, wa_addons(kind, plan_tier)").eq("tenant_id", tenantId);
    grants = (rows ?? []).flatMap(r => {
      const embed = (r as unknown as { wa_addons?: unknown }).wa_addons;
      const a = (Array.isArray(embed) ? embed[0] : embed) as { kind?: string; plan_tier?: string | null } | null | undefined;
      const row = r as unknown as { quantity?: number; starts_at?: string | null; ends_at?: string | null };
      return a?.kind ? [{ kind: a.kind, plan_tier: a.plan_tier ?? null, quantity: Number(row.quantity ?? 1), starts_at: row.starts_at ?? null, ends_at: row.ends_at ?? null }] : [];
    });
  } catch { /* fail closed: Inbox */ }
  const ent = computeEntitlements({ tenantId, status, tier, plan, grants });
  cache.set(tenantId, { at: Date.now(), ent });
  return ent;
}

/** The refusal for a feature this plan does not include, written for the person who hit it. */
export function featureRefusal(feature: Feature): string {
  return `${FEATURE_LABEL[feature]} ${FEATURE_LABEL[feature].includes(" and ") ? "are" : "is"} part of the ${FEATURE_PLAN[feature]} plan. Contact us to upgrade.`;
}

export type CountKind = "seats" | "numbers" | "flows" | "rules";
const COUNT_NOUN: Record<CountKind, [string, string]> = {
  seats: ["seat", "seats"], numbers: ["WhatsApp number", "WhatsApp numbers"],
  flows: ["chatbot flow", "chatbot flows"], rules: ["event rule", "event rules"],
};

/** Why adding one more would go past the plan, or null if it fits. */
export function countRefusal(ent: Entitlements, kind: CountKind, current: number): string | null {
  const limit = ent[kind];
  if (limit === null || current < limit) return null;
  const [one, many] = COUNT_NOUN[kind];
  if (limit === 0) return `${many[0].toUpperCase()}${many.slice(1)} are part of the Growth plan. Contact us to upgrade.`;
  const buy = kind === "seats" || kind === "numbers" ? ` Add an extra ${one}, or upgrade your plan.` : " Upgrade your plan for more.";
  return `Your plan includes ${limit} ${limit === 1 ? one : many} and you are using ${current}.${buy}`;
}

/**
 * The channel as the AI should see it. Per-number persona and knowledge base
 * are a Growth feature: without it, the channel's own agent and KB tag are
 * ignored and the business-wide ones answer. A conversation's own override
 * (a flow-stamped tag, a pinned agent) is not touched.
 */
export async function aiChannel<C extends { tenantId?: string | null; agentId?: string | null; kbTag?: string | null }>(channel: C | null | undefined): Promise<C | null | undefined> {
  if (!channel) return channel;
  // Kept: a channel with no tenant is the env number / a pre-0083 row, both the company's.
  const ent = await entitlementsFor(channel.tenantId ?? COMPANY_TENANT_ID);
  return ent.features.has("per_number_ai") ? channel : { ...channel, agentId: null, kbTag: null };
}

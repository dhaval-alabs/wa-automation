// What a business may spend of Mindbird's AI, and what every AI call cost.
//
// ── Who pays (decided per call in genai.ts) ─────────────────────────────────
//
//   own      the business saved its own key. Its provider bills it directly;
//            we record the usage (so the owner sees it) but never cap it.
//   company  the company's own tenant, or platform work with no tenant (a cron
//            sweep). Our cost, recorded, never capped.
//   platform everyone else: Mindbird's Gemini, the default since 0129, inside
//            the business's monthly AI credits (plan + packs).
//
// ── Money, not calls ────────────────────────────────────────────────────────
//
// The cap is a cost ceiling in micro-USD: credits × AI_CREDIT_PAISE, converted
// at USD_INR_RATE. Every call is priced from the token counts Google returns
// (aipricing.ts). So retries, tool-call turns and question rewrites cannot be
// mistaken for extra "replies", and a heavy image or voice note costs what it
// costs. 0129 has the long version.
//
// ── Why this refuses rather than warns ──────────────────────────────────────
//
// A runaway AI loop is an invoice that grows while everybody sleeps. What a
// refusal breaks is bounded: the bot stops answering and the chat waits for a
// person, the same state as switching AI off in Settings. Nothing is lost.
//
// ── When the meter itself cannot run ────────────────────────────────────────
//
//   meter functions missing (0129 not applied) → CLOSED. Mindbird AI is now on
//     by default for every business, so "open" would mean unmetered spend for
//     all of them; and before 0129 they had no AI at all, so closed changes
//     nothing anybody had. The health board shows it.
//   a transient database error → OPEN, logged. Bounded by how long the
//     database is down; switching off every business's AI for a blip is worse.

import { serviceDb } from "./supabase";
import { COMPANY_TENANT_ID } from "./tenant";
import { aiCreditsFor } from "./planlimits";
import { allowanceMicros, creditsFor, paiseToMicros, type Usage } from "./aipricing";

export type AiPurpose =
  | "reply" | "rewrite" | "tone" | "classify" | "followup" | "brief"
  | "transform" | "embed" | "voice" | "askdata" | "audit";

export type KeySource = "platform" | "own" | "company";
export type AiProvider = "google" | "openai" | "anthropic";

/** 'YYYY-MM' for the current month, in UTC so it does not shift by host. */
export function currentPeriod(at = new Date()): string {
  return `${at.getUTCFullYear()}-${String(at.getUTCMonth() + 1).padStart(2, "0")}`;
}

/** 'YYYY-MM-DD' in UTC. */
export function currentDay(at = new Date()): string {
  return at.toISOString().slice(0, 10);
}

/**
 * The key Mindbird's own AI runs on for businesses: a separate Google project
 * (MANAGED_GEMINI_API_KEY) so their spend, quota and any key suspension stay
 * apart from the company's own. NEVER the company's GEMINI_API_KEY: on 9 Dec
 * 2026 MindBird.in's bot was found running on Analytix Labs' key because the
 * managed key was not set. No managed key → "" → no AI for that business
 * unless it saves its own key.
 */
export function managedGeminiKey(): string {
  return (process.env.MANAGED_GEMINI_API_KEY || "").trim();
}

export const DEFAULT_BURST = 300;

/** AI calls one business may make on our key in 10 minutes. "0" = no burst limit. */
export function burstLimit(): number {
  const raw = (process.env.AI_BURST_PER_10_MIN ?? "").trim();
  if (!raw) return DEFAULT_BURST;
  const v = Number(raw);
  return Number.isInteger(v) && v >= 0 ? v : DEFAULT_BURST;
}

/** All businesses together, per month, on our key. Unset = no platform ceiling. */
export function platformBudgetMicros(rate?: number): number | null {
  const raw = (process.env.AI_PLATFORM_MONTHLY_BUDGET_INR ?? "").trim();
  if (!raw) return null;
  const inr = Number(raw);
  if (!Number.isFinite(inr) || inr <= 0) return null;
  return paiseToMicros(inr * 100, rate);
}

export interface BudgetVerdict {
  allowed: boolean;
  /** Why it was refused. */
  reason?: "allowance" | "platform" | "burst" | "not-included" | "meter-missing";
  /** Why it was not checked at all. */
  exempt?: "own-key" | "company";
  usedMicros?: number;
  limitMicros?: number | null;
  credits?: number | null;
}

function meterMissing(error: { code?: string; message?: string }): boolean {
  return error.code === "PGRST202" || error.code === "42883"
    || /could not find the function|function .* does not exist/i.test(error.message ?? "");
}

/** May this call run? Only Mindbird's key is checked. */
export async function checkAiBudget(tenantId: string | null, keySource: KeySource): Promise<BudgetVerdict> {
  if (keySource === "own") return { allowed: true, exempt: "own-key" };
  if (keySource === "company" || !tenantId || tenantId === COMPANY_TENANT_ID) return { allowed: true, exempt: "company" };

  const credits = await aiCreditsFor(tenantId);
  if (credits === 0) return { allowed: false, reason: "not-included", credits: 0 };
  const limitMicros = allowanceMicros(credits);

  try {
    const { data, error } = await serviceDb().rpc("ai_meter_check", {
      p_tenant: tenantId,
      p_period: currentPeriod(),
      p_cost_limit: limitMicros,
      p_burst_limit: burstLimit(),
      p_platform_limit: platformBudgetMicros(),
    });
    if (error) {
      if (meterMissing(error)) {
        console.error("[aibudget] ai_meter_check missing — run migration 0129. Mindbird AI is off until then.");
        return { allowed: false, reason: "meter-missing", credits, limitMicros };
      }
      console.error(`[aibudget] not checked for ${tenantId} — ${error.message}`);
      return { allowed: true, credits, limitMicros };
    }
    const row = Array.isArray(data) ? data[0] : data;
    if (!row || typeof row.allowed !== "boolean") return { allowed: true, credits, limitMicros };
    void maybeAlertCredits(tenantId, Number(row.used_micros) || 0, limitMicros, credits);
    return {
      allowed: row.allowed,
      ...(row.reason ? { reason: row.reason as BudgetVerdict["reason"] } : {}),
      usedMicros: Number(row.used_micros) || 0,
      limitMicros,
      credits,
    };
  } catch (e) {
    console.error("[aibudget] meter threw", e);
    return { allowed: true, credits, limitMicros };
  }
}

/**
 * Record what one call cost. Fire-and-forget: the reply has already been
 * produced, and a ledger hiccup must never cost the customer their answer.
 */
export function recordAiSpend(e: {
  tenantId: string | null;
  keySource: KeySource;
  provider: AiProvider;
  model: string;
  purpose: AiPurpose;
  usage: Usage;
  costMicros: number;
  at?: Date;
}): void {
  if (!e.usage.inputTokens && !e.usage.outputTokens) return;
  try {
    const call = serviceDb().rpc("ai_spend_record", {
      // Kept: a null tenant is AI work with no tenant context, which genai.ts /
      // tenantsecrets.ts run on the company's own keys — so it is the company's spend.
      p_tenant: e.tenantId ?? COMPANY_TENANT_ID,
      p_day: currentDay(e.at),
      p_provider: e.provider,
      p_model: e.model,
      p_purpose: e.purpose,
      p_key_source: e.keySource,
      p_input: e.usage.inputTokens,
      p_cached: e.usage.cachedTokens,
      p_output: e.usage.outputTokens,
      p_cost: e.costMicros,
    });
    void Promise.resolve(call).then(
      r => { if (r && (r as { error?: { message?: string } }).error) console.error("[aibudget] spend not recorded:", (r as { error: { message?: string } }).error.message); },
      err => console.error("[aibudget] spend not recorded:", err),
    );
  } catch (err) {
    console.error("[aibudget] spend not recorded:", err);
  }
}

export interface AiUsageSummary {
  /** Credits used this month on Mindbird's key, to one decimal. */
  usedCredits: number;
  /** null = no ceiling. */
  allowanceCredits: number | null;
  costMicros: number;
  calls: number;
}

/** A business's Mindbird AI this month, for the portal meter and the owner board. */
export async function aiUsageFor(tenantId: string, period = currentPeriod()): Promise<AiUsageSummary> {
  let costMicros = 0, calls = 0;
  try {
    const { data } = await serviceDb()
      .from("wa_ai_usage").select("calls, cost_micros").eq("tenant_id", tenantId).eq("period", period).maybeSingle();
    const r = data as { calls?: number; cost_micros?: number } | null;
    costMicros = Number(r?.cost_micros ?? 0) || 0;
    calls = Number(r?.calls ?? 0) || 0;
  } catch { /* zeros */ }
  return { usedCredits: creditsFor(costMicros), allowanceCredits: await aiCreditsFor(tenantId), costMicros, calls };
}

function nextMonthName(at = new Date()): string {
  const d = new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth() + 1, 1));
  return d.toLocaleString("en-GB", { month: "long", timeZone: "UTC" });
}

/** The message a person sees when Mindbird AI will not answer. */
export function overBudgetMessage(v: BudgetVerdict): string {
  const tail = "Messages still arrive and nothing is lost; chats wait for your team in the meantime.";
  switch (v.reason) {
    case "not-included":
      return `Mindbird AI is not included in this workspace's plan. Add AI credits, or your own AI key in Settings → Integrations. ${tail}`;
    case "platform":
      return `Mindbird AI is paused for a short while. ${tail}`;
    case "burst":
      return `The assistant paused for a few minutes after an unusual burst of activity. ${tail}`;
    case "meter-missing":
      return `Mindbird AI is not switched on yet for this deployment. ${tail}`;
    default:
      return `This workspace has used its ${v.credits ?? "monthly"} AI credits for the month. `
        + `The assistant answers again on 1 ${nextMonthName()}, or sooner with more AI credits or your own AI key in Settings → Integrations. ${tail}`;
  }
}

// ── One conversation per day (0129: wa_ai_conv_daily) ───────────────────────

export const DEFAULT_CONV_DAILY = 40;

/** AI replies one conversation may get per day, on any key. "0" = no limit. */
export function convDailyLimit(): number {
  const raw = (process.env.AI_CONV_DAILY_LIMIT ?? "").trim();
  if (!raw) return DEFAULT_CONV_DAILY;
  const v = Number(raw);
  return Number.isInteger(v) && v >= 0 ? v : DEFAULT_CONV_DAILY;
}

/**
 * Count one AI reply for a conversation and say whether it may happen. A loop
 * guard, so it fails OPEN: if the counter cannot be reached, the reply goes.
 */
export async function conversationAiAllowed(tenantId: string | null, convKey: string, at = new Date()): Promise<boolean> {
  const limit = convDailyLimit();
  if (!tenantId || !convKey || limit === 0) return true;
  try {
    const { data, error } = await serviceDb().rpc("ai_conv_hit", { p_tenant: tenantId, p_key: convKey, p_day: currentDay(at), p_limit: limit });
    if (error) return true;
    return data !== false;
  } catch {
    return true;
  }
}

// ── 80% and 100% of the month's credits: tell the business's admins ─────────
//
// Once per level per month. The claim is an INSERT of a marker row, so two
// servers crossing the line at the same moment cannot both send: the second
// insert hits the primary key and stops.

const alerted = new Set<string>();

export function creditLevel(usedMicros: number, limitMicros: number | null): "warn" | "full" | null {
  if (limitMicros === null || limitMicros <= 0) return null;
  if (usedMicros >= limitMicros) return "full";
  if (usedMicros >= limitMicros * 0.8) return "warn";
  return null;
}

async function maybeAlertCredits(tenantId: string, usedMicros: number, limitMicros: number | null, credits: number | null): Promise<void> {
  const level = creditLevel(usedMicros, limitMicros);
  if (!level) return;
  const period = currentPeriod();
  const memo = `${tenantId}:${period}:${level}`;
  if (alerted.has(memo)) return;
  alerted.add(memo);
  try {
    const db = serviceDb();
    const { error } = await db.from("wa_settings").insert({
      tenant_id: tenantId, key: `ai_credit_alert:${period}:${level}`, value: { at: new Date().toISOString() }, updated_at: new Date().toISOString(),
    });
    if (error) return;   // already claimed (or the table refused): never a duplicate email
    const { data: users } = await db.from("wa_users").select("email, role, active").eq("tenant_id", tenantId).eq("role", "admin").eq("active", true);
    const to = [...new Set(((users ?? []) as { email?: string }[]).map(u => (u.email ?? "").trim().toLowerCase()).filter(e => /@/.test(e)))];
    if (!to.length) return;
    const { sendMail } = await import("./mail");
    const mail = creditAlertMail(level, credits);
    for (const addr of to) await sendMail({ to: addr, subject: mail.subject, text: mail.text, kind: "alert", tenantId }).catch(() => null);
  } catch (e) {
    console.error("[aibudget] credit alert failed", e);
  }
}

export function creditAlertMail(level: "warn" | "full", credits: number | null): { subject: string; text: string } {
  const n = credits === null ? "your" : `your ${credits.toLocaleString("en-IN")}`;
  if (level === "full") {
    return {
      subject: "Your AI credits for this month are used up",
      text: `Your workspace has used ${n} AI credits for this month, so the AI assistant has stopped answering. `
        + "Customers' messages still arrive and nothing is lost: chats now wait for your team.\n\n"
        + `The credits renew on 1 ${nextMonthName()}. To turn the assistant back on sooner, add more AI credits, or add your own AI key in Settings > AI.`,
    };
  }
  return {
    subject: "You have used 80% of this month's AI credits",
    text: `Your workspace has used 80% of ${n} AI credits for this month. When they run out, the AI assistant stops answering until 1 ${nextMonthName()} `
      + "and chats wait for your team.\n\nTo avoid that, add more AI credits, or add your own AI key in Settings > AI.",
  };
}

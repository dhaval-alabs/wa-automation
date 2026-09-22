// A ceiling on what one tenant can spend of the platform's AI budget.
//
// tenantsecrets.ts registers GEMINI_API_KEY with the "platform" fallback — a
// tenant without their own key uses Mindbird's — and calls it "the cost leak"
// in its own comments. It was right: every AI reply, knowledge-base embedding
// and voice transcription for every tenant was billed to one Google account,
// unmetered, with no way to attribute a spike or stop one.
//
// ── Who is metered, and who is not ──────────────────────────────────────────
//
//   • a tenant with their OWN key — not metered. Google bills them directly
//     and what they spend is not Mindbird's business.
//   • the COMPANY tenant — not metered. It operates the platform and pays that
//     bill, so counting it against itself is counting its own money twice.
//   • everyone else — metered, because they are spending someone else's money.
//
// ── Why this refuses rather than warns ──────────────────────────────────────
//
// The opposite choice to sendgate.ts, which fails OPEN, and the difference is
// worth stating. A suspended tenant's message not sending is a customer of
// theirs waiting; a runaway AI loop is an invoice that grows while everybody
// sleeps. Warning costs money in exactly the case a cap exists for.
//
// What refusal actually breaks is bounded: the bot stops answering and the
// conversation waits for a human, which is the same state as the AI being
// switched off in Settings. Nothing is lost and no message is dropped.
//
// ── Where it is enforced ────────────────────────────────────────────────────
//
// genai() — the single place a Gemini client is obtained, for replies,
// embeddings and transcription alike. Enforcing there means a new AI feature
// is covered on the day it is written rather than on the day somebody
// remembers to add a check.

import { serviceDb } from "./supabase";
import { currentTenantId } from "./tenantstore";
import { COMPANY_TENANT_ID } from "./tenant";

/** The ceiling when nothing is configured. Present rather than absent, so a
 *  deployment that never thinks about this is still bounded. */
export const DEFAULT_MONTHLY_LIMIT = 10_000;

/**
 * Operations per tenant per calendar month.
 *
 * Three inputs that must not be collapsed into two:
 *
 *   unset     → the default ceiling. A deployment that has not thought about
 *               this is bounded anyway, which is the whole point.
 *   "0"       → deliberately no ceiling. Somebody typed a zero; that is a
 *               decision and it is honoured.
 *   nonsense  → the default. "abc" or "-5" must not read as "unlimited",
 *               which is how a typo becomes an open tap.
 */
export function monthlyLimit(): number {
  const raw = (process.env.AI_MONTHLY_CALL_LIMIT ?? "").trim();
  if (!raw) return DEFAULT_MONTHLY_LIMIT;
  const n = parseInt(raw, 10);
  if (!Number.isFinite(n) || n < 0) return DEFAULT_MONTHLY_LIMIT;
  return n;
}

/** 'YYYY-MM' for the current month, in UTC so it does not shift by host. */
export function currentPeriod(at = new Date()): string {
  return `${at.getUTCFullYear()}-${String(at.getUTCMonth() + 1).padStart(2, "0")}`;
}

export interface BudgetVerdict {
  /** May this operation proceed? */
  allowed: boolean;
  /** Why it was not counted at all, when that is the case. */
  exempt?: "own-key" | "company" | "no-tenant" | "unmetered";
  used?: number;
  limit?: number;
}

const OK: BudgetVerdict = { allowed: true };

/**
 * Count one AI operation against the current tenant, and say whether it may
 * run.
 *
 * `usingPlatformKey` is passed in rather than re-derived, because the caller
 * has just resolved the key and asking tenantSecrets again would be a second
 * round trip that could disagree with the first.
 *
 * Degrades OPEN on any failure. The alternative is that an unapplied migration
 * or a brief database problem silently switches off every tenant's AI, which
 * is a worse and much less visible outcome than a few uncounted calls. The
 * health board reports when the meter is not running.
 */
export async function chargeAiCall(usingPlatformKey: boolean): Promise<BudgetVerdict> {
  if (!usingPlatformKey) return { allowed: true, exempt: "own-key" };

  const tenantId = currentTenantId();
  // Outside a tenant context there is only the platform's own work — a cron
  // sweep, a script. That is the company's spend by definition.
  if (!tenantId) return { allowed: true, exempt: "no-tenant" };
  if (tenantId === COMPANY_TENANT_ID) return { allowed: true, exempt: "company" };

  const limit = monthlyLimit();
  if (limit <= 0) return { allowed: true, exempt: "unmetered" };

  try {
    const { data, error } = await serviceDb().rpc("ai_usage_hit", {
      p_tenant: tenantId,
      p_period: currentPeriod(),
      p_limit: limit,
    });
    if (error) {
      console.error(`[aibudget] not counted for ${tenantId} — ${error.message}`);
      return OK;
    }
    const row = Array.isArray(data) ? data[0] : data;
    if (!row || typeof row.allowed !== "boolean") return OK;
    return { allowed: row.allowed, used: Number(row.used) || 0, limit };
  } catch (e) {
    console.error("[aibudget] meter threw", e);
    return OK;
  }
}

/** What a tenant has used this month. For the owner board and the portal. */
export async function usageFor(tenantId: string, period = currentPeriod()): Promise<number> {
  try {
    const { data } = await serviceDb()
      .from("wa_ai_usage").select("calls").eq("tenant_id", tenantId).eq("period", period).maybeSingle();
    return Number((data as { calls?: number } | null)?.calls ?? 0);
  } catch {
    return 0;
  }
}

/** The message a person sees when their tenant has run out. */
export function overBudgetMessage(v: BudgetVerdict): string {
  return `This workspace has used its AI allowance for the month (${v.used ?? "?"} of ${v.limit ?? "?"} operations). `
    + "Replies still arrive and nothing is lost — the assistant simply will not answer until the allowance resets "
    + "or a Gemini API key is added in Settings → Integrations.";
}

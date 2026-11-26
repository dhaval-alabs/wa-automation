// What a business may store, how big an upload may be, and how long things are kept.
//
// Effective limits = the plan (wa_plans, 0124)
//                  + the owner board's per-business overrides (tenants.limits_override, Enterprise deals)
//                  + active add-ons (wa_tenant_addons): storage packs add GB, Extended history adds months.
//
// Rules that are deliberate:
// - The company tenant (our own account) has no storage limit and keeps everything.
// - A business with no plan, or whose catalogue cannot be read, gets the Inbox
//   limits: the strictest paid plan. Never "unlimited by accident".
// - NULL means unlimited / never, as in wa_plans. Never a sentinel.
// - Customer files and messages are never refused because of these limits; they
//   only govern what a team member uploads in the portal and how long files stay.

import { serviceDb } from "./supabase";
import { COMPANY_TENANT_ID } from "./tenant";

const MB = 1024 * 1024;
const GB = 1024 * MB;

export interface PlanLimitRow {
  tier: string;
  storage_gb: number | null;
  max_photo_mb: number | null;
  max_file_mb: number | null;
  file_retention_months: number | null;
  fast_search_months: number | null;
  voice_retention_days: number | null;
}

export interface AddonGrant {
  kind: "storage" | "history" | "seat" | "number";   // seat and number grants are counted in entitlements.ts
  storage_gb: number | null;
  history_months: number | null;
  plan_tier: string | null;
  quantity: number;
  starts_at: string | null;
  ends_at: string | null;
}

export type LimitsSource = "company" | "plan" | "default";

export interface Limits {
  tier: string | null;
  source: LimitsSource;
  storageBytes: number | null;
  maxPhotoBytes: number | null;
  maxFileBytes: number | null;
  fileRetentionMonths: number | null;
  fastSearchMonths: number | null;
  voiceRetentionDays: number | null;
}

// Mirrors the 'inbox' row of 0124. Used when a business has no plan or the
// catalogue cannot be read, so a missing migration fails closed, not open.
export const INBOX_DEFAULTS: PlanLimitRow = {
  tier: "inbox", storage_gb: 5, max_photo_mb: 5, max_file_mb: 5,
  file_retention_months: 12, fast_search_months: 12, voice_retention_days: 90,
};

// WhatsApp's own ceilings: photos 5 MB, documents 100 MB. Even unlimited plans
// cannot send more than Meta accepts.
export const WHATSAPP_MAX_PHOTO_MB = 5;
export const WHATSAPP_MAX_DOCUMENT_MB = 100;

const OVERRIDE_KEYS = ["storage_gb", "max_photo_mb", "max_file_mb", "file_retention_months", "fast_search_months", "voice_retention_days"] as const;

function cleanOverride(raw: unknown): Partial<PlanLimitRow> {
  const out: Partial<PlanLimitRow> = {};
  if (!raw || typeof raw !== "object") return out;
  for (const k of OVERRIDE_KEYS) {
    const v = (raw as Record<string, unknown>)[k];
    if (v === null) out[k] = null;                                   // explicit unlimited
    else if (typeof v === "number" && Number.isInteger(v) && v > 0) out[k] = v;
  }
  return out;
}

function addonActive(a: Pick<AddonGrant, "starts_at" | "ends_at">, now: number): boolean {
  if (a.starts_at && Date.parse(a.starts_at) > now) return false;
  if (a.ends_at && Date.parse(a.ends_at) <= now) return false;
  return true;
}

const cap = (n: number | null, max: number): number => (n === null ? max : Math.min(n, max));

export function effectiveLimits(input: {
  tenantId: string;
  plan: PlanLimitRow | null;
  override?: unknown;
  addons?: AddonGrant[];
  now?: number;
}): Limits {
  if (input.tenantId === COMPANY_TENANT_ID) {
    return {
      tier: input.plan?.tier ?? null, source: "company", storageBytes: null,
      maxPhotoBytes: WHATSAPP_MAX_PHOTO_MB * MB, maxFileBytes: WHATSAPP_MAX_DOCUMENT_MB * MB,
      fileRetentionMonths: null, fastSearchMonths: null, voiceRetentionDays: null,
    };
  }
  const source: LimitsSource = input.plan ? "plan" : "default";
  const base: PlanLimitRow = { ...(input.plan ?? INBOX_DEFAULTS), ...cleanOverride(input.override) };
  const now = input.now ?? Date.now();

  let storageGb = base.storage_gb;
  let fileMonths = base.file_retention_months;
  let searchMonths = base.fast_search_months;
  for (const a of input.addons ?? []) {
    if (!addonActive(a, now)) continue;
    const qty = Math.max(1, Math.min(100, Math.floor(a.quantity || 1)));
    if (a.kind === "storage" && a.storage_gb && storageGb !== null) storageGb += a.storage_gb * qty;
    // Extended history only counts for the plan it was sold for.
    if (a.kind === "history" && a.history_months && (!a.plan_tier || a.plan_tier === base.tier)) {
      if (fileMonths !== null) fileMonths += a.history_months * qty;
      if (searchMonths !== null) searchMonths += a.history_months * qty;
    }
  }

  return {
    tier: base.tier, source,
    storageBytes: storageGb === null ? null : storageGb * GB,
    maxPhotoBytes: cap(base.max_photo_mb, WHATSAPP_MAX_PHOTO_MB) * MB,
    maxFileBytes: cap(base.max_file_mb, WHATSAPP_MAX_DOCUMENT_MB) * MB,
    fileRetentionMonths: fileMonths,
    fastSearchMonths: searchMonths,
    voiceRetentionDays: base.voice_retention_days,
  };
}

/** Why an upload of this size and type is over the limit, or null if it fits. Written for the person uploading. */
export function uploadLimitProblem(limits: Limits, file: { type: string; size: number }, usedBytes: number): string | null {
  const isPhoto = /^image\//i.test(file.type || "");
  const max = isPhoto ? limits.maxPhotoBytes : limits.maxFileBytes;
  if (max !== null && file.size > max) {
    const mb = Math.round(max / MB);
    return isPhoto
      ? `Photos can be up to ${mb} MB. Please use a smaller photo.`
      : `Files can be up to ${mb} MB on your plan. Compress it, or upgrade for larger files.`;
  }
  if (limits.storageBytes !== null && usedBytes + file.size > limits.storageBytes) {
    return "Your file storage is full. Remove old files, or add a storage pack from Settings.";
  }
  return null;
}

/** Storage used as a share of the allowance: drives the 80% and 100% warnings. */
export function storageState(limits: Limits, usedBytes: number): { usedBytes: number; limitBytes: number | null; pct: number | null; level: "ok" | "warn" | "full" } {
  if (limits.storageBytes === null) return { usedBytes, limitBytes: null, pct: null, level: "ok" };
  const pct = limits.storageBytes === 0 ? 100 : Math.round((usedBytes / limits.storageBytes) * 100);
  return { usedBytes, limitBytes: limits.storageBytes, pct, level: pct >= 100 ? "full" : pct >= 80 ? "warn" : "ok" };
}

// ── Loading ─────────────────────────────────────────────────────────────────

const TTL_MS = 60_000;
const cache = new Map<string, { at: number; limits: Limits }>();

/** The business's effective limits. Never throws: a read failure gives the Inbox limits (or the company's). */
export async function limitsFor(tenantId: string): Promise<Limits> {
  const hit = cache.get(tenantId);
  if (hit && Date.now() - hit.at < TTL_MS) return hit.limits;

  let plan: PlanLimitRow | null = null, override: unknown = {}, addons: AddonGrant[] = [];
  try {
    const db = serviceDb();
    const { data: t } = await db.from("tenants").select("plan, limits_override").eq("id", tenantId).maybeSingle();
    override = t?.limits_override ?? {};
    if (t?.plan) {
      const { data: p } = await db.from("wa_plans")
        .select("tier, storage_gb, max_photo_mb, max_file_mb, file_retention_months, fast_search_months, voice_retention_days")
        .eq("tier", t.plan).maybeSingle();
      plan = (p as PlanLimitRow | null) ?? null;
    }
    const { data: rows } = await db.from("wa_tenant_addons")
      .select("quantity, starts_at, ends_at, wa_addons(kind, storage_gb, history_months, plan_tier)")
      .eq("tenant_id", tenantId);
    addons = (rows ?? []).flatMap(r => {
      // The embedded catalogue row can come back as an object or a one-element array.
      const embed = (r as unknown as { wa_addons?: unknown }).wa_addons;
      const a = (Array.isArray(embed) ? embed[0] : embed) as Record<string, unknown> | null | undefined;
      if (!a) return [];
      return [{
        kind: a.kind as AddonGrant["kind"], storage_gb: (a.storage_gb as number | null) ?? null,
        history_months: (a.history_months as number | null) ?? null, plan_tier: (a.plan_tier as string | null) ?? null,
        quantity: Number((r as { quantity?: number }).quantity ?? 1),
        starts_at: (r as { starts_at?: string | null }).starts_at ?? null, ends_at: (r as { ends_at?: string | null }).ends_at ?? null,
      }];
    });
  } catch { /* fail closed below: plan stays null → Inbox limits */ }

  const limits = effectiveLimits({ tenantId, plan, override, addons });
  cache.set(tenantId, { at: Date.now(), limits });
  return limits;
}

/**
 * Bytes this business stores, from the file ledger. 0 when the ledger cannot be
 * read. For DISPLAY only (the storage meter): an upload check must use
 * storageUsedBytesStrict, because 0 here would let every upload through.
 */
export async function storageUsedBytes(tenantId: string): Promise<number> {
  try {
    return await storageUsedBytesStrict(tenantId);
  } catch { return 0; }
}

/** The ledger could not say how much this business stores. Retryable. */
export class StorageUsageUnavailable extends Error {}

/**
 * Bytes this business stores, or throws StorageUsageUnavailable. Used by the
 * upload checks, which fail CLOSED: an unreadable ledger used to read as
 * "nothing stored" and the storage allowance stopped applying.
 */
export async function storageUsedBytesStrict(tenantId: string): Promise<number> {
  let res: { data: unknown; error: { message?: string } | null };
  try {
    res = await serviceDb().rpc("media_usage_bytes", { p_tenant: tenantId });
  } catch (e) {
    throw new StorageUsageUnavailable(e instanceof Error ? e.message : String(e));
  }
  if (res.error) throw new StorageUsageUnavailable(res.error.message ?? "media_usage_bytes failed");
  const n = Number(res.data ?? 0);
  if (!Number.isFinite(n) || n < 0) throw new StorageUsageUnavailable("media_usage_bytes returned no number");
  return n;
}

// ── AI credits (0129) ───────────────────────────────────────────────────────
//
// Mindbird's own Gemini, inside a monthly allowance: the plan's credits plus
// any AI packs, unless the owner set an override. One credit is a fixed amount
// of real AI cost (aipricing.ts). Read on its own, not inside limitsFor, so an
// unapplied 0129 can never knock the storage limits back to Inbox.

/** Mirrors the 'inbox' row of 0129: what a business with no plan gets. */
export const INBOX_AI_CREDITS = 300;

export interface AiAddon { ai_credits: number | null; quantity: number; starts_at: string | null; ends_at: string | null }

/**
 * Credits per month. null = no ceiling (the company, or a plan or override
 * that says so). 0 = Mindbird AI is off for this business.
 *
 *   override ai_credits_month: null → no ceiling; an integer ≥ 0 → exactly that
 *   no plan, or a plan we cannot read → the Inbox allowance (fail small, not open)
 */
export function effectiveAiCredits(input: {
  tenantId: string;
  planCredits: number | null | undefined;
  planKnown: boolean;
  override?: unknown;
  addons?: AiAddon[];
  now?: number;
}): number | null {
  if (input.tenantId === COMPANY_TENANT_ID) return null;
  const o = input.override && typeof input.override === "object" ? input.override as Record<string, unknown> : {};
  let base: number | null;
  if ("ai_credits_month" in o && o.ai_credits_month === null) base = null;
  else if (typeof o.ai_credits_month === "number" && Number.isInteger(o.ai_credits_month) && o.ai_credits_month >= 0) base = o.ai_credits_month;
  else if (!input.planKnown) base = INBOX_AI_CREDITS;
  else base = input.planCredits === undefined ? INBOX_AI_CREDITS : input.planCredits;
  if (base === null) return null;

  const now = input.now ?? Date.now();
  let total = base;
  for (const a of input.addons ?? []) {
    if (!addonActive(a, now) || !a.ai_credits || a.ai_credits <= 0) continue;
    total += a.ai_credits * Math.max(1, Math.min(100, Math.floor(a.quantity || 1)));
  }
  return total;
}

const aiCache = new Map<string, { at: number; credits: number | null }>();

/** The business's monthly AI credits. Never throws: a read failure gives the Inbox allowance. */
export async function aiCreditsFor(tenantId: string): Promise<number | null> {
  if (tenantId === COMPANY_TENANT_ID) return null;
  const hit = aiCache.get(tenantId);
  if (hit && Date.now() - hit.at < TTL_MS) return hit.credits;

  let planCredits: number | null | undefined, planKnown = false, override: unknown = {}, addons: AiAddon[] = [];
  try {
    const db = serviceDb();
    const { data: t } = await db.from("tenants").select("plan, limits_override").eq("id", tenantId).maybeSingle();
    override = t?.limits_override ?? {};
    if (t?.plan) {
      const { data: p, error } = await db.from("wa_plans").select("ai_credits_month").eq("tier", t.plan).maybeSingle();
      if (!error && p) { planKnown = true; planCredits = (p as { ai_credits_month: number | null }).ai_credits_month; }
    }
    const { data: rows, error: addErr } = await db.from("wa_tenant_addons")
      .select("quantity, starts_at, ends_at, wa_addons(kind, ai_credits)")
      .eq("tenant_id", tenantId);
    if (!addErr) {
      addons = (rows ?? []).flatMap(r => {
        const embed = (r as unknown as { wa_addons?: unknown }).wa_addons;
        const a = (Array.isArray(embed) ? embed[0] : embed) as Record<string, unknown> | null | undefined;
        if (!a || a.kind !== "ai") return [];
        return [{
          ai_credits: (a.ai_credits as number | null) ?? null,
          quantity: Number((r as { quantity?: number }).quantity ?? 1),
          starts_at: (r as { starts_at?: string | null }).starts_at ?? null,
          ends_at: (r as { ends_at?: string | null }).ends_at ?? null,
        }];
      });
    }
  } catch { /* fall through: Inbox allowance */ }

  const credits = effectiveAiCredits({ tenantId, planCredits, planKnown, override, addons });
  aiCache.set(tenantId, { at: Date.now(), credits });
  return credits;
}

export function clearAiCreditsCache(): void { aiCache.clear(); }

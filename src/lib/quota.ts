// Daily send cap — derived from Meta, kept conservatively low for safety.
//
// Meta assigns each WhatsApp number a "messaging limit tier" (how many unique
// business-initiated conversations you may start per rolling 24h). Rather than a
// blind hardcoded cap, we read that tier from the Graph API and send only a
// SAFE FRACTION of it (default 80%) — so we never bump Meta's ceiling (which can
// hurt the number's quality rating) and the cap rises automatically as Meta
// lifts the tier. If the tier can't be read (Meta outage / not configured) we
// fall back to WA_DAILY_LIMIT so sending never wedges.
//
// Env:
//   WA_SAFETY_PCT       — % of the Meta tier we actually send (default 80)
//   WA_DAILY_LIMIT      — fallback cap when the tier is unknown (default 900)
//   WA_DAILY_LIMIT_MAX  — optional absolute ceiling regardless of tier (unset = none)

import { getCreds } from "./whatsapp";
import { db } from "./supabase";
import { tenantCache } from "./tenantcache";
import { viewNumber } from "./numberview";

const GRAPH = `https://graph.facebook.com/${process.env.META_GRAPH_VERSION || "v22.0"}`;

// Meta tier → business-initiated conversations allowed per 24h.
// Meta's current ladder in WhatsApp Manager is 250 / 2000 / 10000 / 100000 /
// Unlimited. TIER_2K was missing, so a number actually on that rung would have
// fallen through to the env cap as if the tier were unreadable. TIER_1K and
// TIER_50 stay for older accounts still reporting them.
export const TIER_TO_DAILY: Record<string, number> = {
  TIER_50: 50, TIER_250: 250, TIER_1K: 1000, TIER_2K: 2000,
  TIER_10K: 10000, TIER_100K: 100000, TIER_UNLIMITED: 1_000_000,
};

export const SAFETY_PCT = Math.min(100, Math.max(5, parseInt(process.env.WA_SAFETY_PCT ?? "80", 10) || 80));
export const ENV_FALLBACK = Math.max(1, parseInt(process.env.WA_DAILY_LIMIT ?? "900", 10) || 900);
const HARD_MAX = process.env.WA_DAILY_LIMIT_MAX ? Math.max(1, parseInt(process.env.WA_DAILY_LIMIT_MAX, 10)) : null;

// Safe cap = SAFETY_PCT% of the tier's allowance, optionally capped at HARD_MAX.
// Returns null when the tier is unknown (caller falls back to ENV_FALLBACK).
export function safeCapFromTier(tier: string | null | undefined): number | null {
  if (!tier) return null;
  const ceiling = TIER_TO_DAILY[tier];
  if (!ceiling) return null;
  let cap = Math.floor((ceiling * SAFETY_PCT) / 100);
  if (cap < 1) cap = 1;
  if (HARD_MAX && cap > HARD_MAX) cap = HARD_MAX;
  return cap;
}

// ── Portal override ─────────────────────────────────────────────────────────
// The cap used to be env-only (WA_DAILY_LIMIT), so changing it meant a redeploy.
// messaging_limit_tier came back empty on every number here; the limit is now
// read from whatsapp_business_manager_messaging_limit (see fetchMetaLimits).
// The operator can still set a lower cap without shipping code.
const CAP_SETTING_KEY = "daily_send_cap";
// Per tenant: the override lives in wa_settings, which is tenant-scoped, so a
// single cache would have applied one business's daily cap to every other one.
const CAP_TTL_MS = 60_000;   // getDailyCap runs per send; don't hit the DB each time
const capCache = tenantCache<number | null>(CAP_TTL_MS);

async function capOverride(): Promise<number | null> {
  const hit = capCache.get();
  if (hit !== undefined) return hit;
  let value: number | null = null;
  try {
    const { data } = await db().from("wa_settings").select("value").eq("key", CAP_SETTING_KEY).maybeSingle();
    const raw = data?.value as unknown;
    const n = typeof raw === "number" ? raw : parseInt(String(raw ?? ""), 10);
    if (Number.isFinite(n) && n > 0) value = Math.floor(n);
  } catch { /* setting unreadable → fall through to Meta/env */ }
  capCache.set(value);
  return value;
}

// Set (or clear, with null) the portal cap. Clears the cache so the next send
// sees it immediately instead of up to a minute later.
export async function setDailyCapOverride(n: number | null): Promise<void> {
  const clean = n === null ? null : Math.max(1, Math.floor(n));
  const { error } = await db().from("wa_settings")
    .upsert({ key: CAP_SETTING_KEY, value: clean, updated_at: new Date().toISOString() }, { onConflict: "tenant_id,key" });
  if (error) throw error;
  capCache.set(clean);
}

export interface MetaLimits { tier: string | null; quality: string | null; displayPhone: string | null; error: string | null }

// Cache the Meta read (15 min) so hot send paths don't call the Graph API per
// message; the tier changes at most a few times a month.
// Per tenant: these limits describe the tenant's OWN WhatsApp number, read
// with their own credentials. Cached globally, one tenant's messaging tier and
// quality rating would have been reported as everybody's.
const TTL_MS = 15 * 60 * 1000;
const cache = tenantCache<MetaLimits>(TTL_MS);

export async function fetchMetaLimits(force = false): Promise<MetaLimits> {
  if (!force) { const hit = cache.get(); if (hit !== undefined) return hit; }
  // The calling business's own number (numberview.ts). getCreds() alone is the
  // deployment's number, which only the company may use — so every other
  // business's cap ignored its own Meta tier and sat on the fallback.
  const { token, phoneId } = getCreds(await viewNumber());
  const blank: MetaLimits = { tier: null, quality: null, displayPhone: null, error: null };
  if (!token || !phoneId) { const d = { ...blank, error: "WhatsApp number not configured" }; cache.set(d); return d; }
  try {
    // Since Meta moved messaging limits to the business portfolio (late 2025),
    // the limit is whatsapp_business_manager_messaging_limit (e.g. TIER_10K,
    // shared by every number in the portfolio); messaging_limit_tier comes back
    // empty. The old field is still read for accounts that report it.
    const r = await fetch(`${GRAPH}/${phoneId}?fields=display_phone_number,quality_rating,messaging_limit_tier,whatsapp_business_manager_messaging_limit`, {
      headers: { Authorization: `Bearer ${token}` }, cache: "no-store",
    });
    const j = await r.json().catch(() => ({}));
    const data: MetaLimits = r.ok
      ? { tier: (j.whatsapp_business_manager_messaging_limit as string) || (j.messaging_limit_tier as string) || null, quality: (j.quality_rating as string) ?? null, displayPhone: (j.display_phone_number as string) ?? null, error: null }
      : { ...blank, error: j?.error?.message || `Meta error (HTTP ${r.status})` };
    cache.set(data);
    return data;
  } catch (e) {
    const d = { ...blank, error: e instanceof Error ? e.message : "Meta fetch error" };
    cache.set(d);
    return d;
  }
}

export interface CapInfo { cap: number; source: "portal" | "meta" | "env"; metaCeiling: number | null; clamped: boolean }

// The effective daily cap for every send path, and where it came from.
// Precedence:
//   1. a cap set in the portal — but never above Meta's tier when we know it,
//      because a manual number must not be able to authorise more than Meta
//      allows;
//   2. SAFETY_PCT% of the Meta tier;
//   3. the env fallback.
// WA_DAILY_LIMIT_MAX still applies as an absolute ceiling over all three.
export async function resolveDailyCap(): Promise<CapInfo> {
  const m = await fetchMetaLimits();
  const metaCeiling = m.tier ? (TIER_TO_DAILY[m.tier] ?? null) : null;
  const override = await capOverride();

  let cap: number;
  let source: CapInfo["source"];
  let clamped = false;
  if (override !== null) {
    source = "portal";
    cap = override;
    if (metaCeiling && cap > metaCeiling) { cap = metaCeiling; clamped = true; }
  } else {
    const safe = safeCapFromTier(m.tier);
    source = safe !== null ? "meta" : "env";
    cap = safe ?? ENV_FALLBACK;
  }
  if (HARD_MAX && cap > HARD_MAX) { cap = HARD_MAX; clamped = true; }
  return { cap: Math.max(1, cap), source, metaCeiling, clamped };
}

export async function getDailyCap(): Promise<number> {
  return (await resolveDailyCap()).cap;
}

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

export interface MetaLimits { tier: string | null; quality: string | null; displayPhone: string | null; error: string | null }

// Cache the Meta read (15 min) so hot send paths don't call the Graph API per
// message; the tier changes at most a few times a month.
let cache: { at: number; data: MetaLimits } | null = null;
const TTL_MS = 15 * 60 * 1000;

export async function fetchMetaLimits(force = false): Promise<MetaLimits> {
  if (!force && cache && Date.now() - cache.at < TTL_MS) return cache.data;
  const { token, phoneId } = getCreds();
  const blank: MetaLimits = { tier: null, quality: null, displayPhone: null, error: null };
  if (!token || !phoneId) { const d = { ...blank, error: "WhatsApp number not configured" }; cache = { at: Date.now(), data: d }; return d; }
  try {
    const r = await fetch(`${GRAPH}/${phoneId}?fields=display_phone_number,quality_rating,messaging_limit_tier`, {
      headers: { Authorization: `Bearer ${token}` }, cache: "no-store",
    });
    const j = await r.json().catch(() => ({}));
    const data: MetaLimits = r.ok
      ? { tier: (j.messaging_limit_tier as string) ?? null, quality: (j.quality_rating as string) ?? null, displayPhone: (j.display_phone_number as string) ?? null, error: null }
      : { ...blank, error: j?.error?.message || `Meta error (HTTP ${r.status})` };
    cache = { at: Date.now(), data };
    return data;
  } catch (e) {
    const d = { ...blank, error: e instanceof Error ? e.message : "Meta fetch error" };
    cache = { at: Date.now(), data: d };
    return d;
  }
}

// The effective daily cap used by every send path: a safe fraction of the Meta
// tier, or the env fallback when the tier can't be read. Cached via fetchMetaLimits.
export async function getDailyCap(): Promise<number> {
  const m = await fetchMetaLimits();
  return safeCapFromTier(m.tier) ?? ENV_FALLBACK;
}

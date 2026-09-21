// Plans, limits, and what a tenant's month costs.
//
// Money is handled in PAISE as integers throughout. It is converted to rupees
// only when rendered. Every function here that returns an amount returns paise,
// and says so in its name or its type, because a mixed-unit money helper is how
// a factor of 100 reaches an invoice.

import { serviceDb } from "./supabase";
export { rupees } from "./money";

export const GST_PCT = 18;

export interface Plan {
  tier: string;
  name: string;
  // null = not priced yet. NOT the same as free, and rendered differently.
  basePricePaise: number | null;
  pricePerSeatPaise: number | null;
  includedSeats: number;
  // null = unlimited. Never compare these without checking for null first;
  // `usage > limit` with a null limit is false in JS, which happens to be
  // correct here, but relying on that is how the next person breaks it.
  maxNumbers: number | null;
  maxMessagesMonth: number | null;
  features: string[];
}

export interface Usage {
  seats: number;
  numbers: number;
  messages30d: number;
}

export interface LimitState {
  used: number;
  limit: number | null;      // null = unlimited
  exceeded: boolean;
  pctUsed: number | null;    // null when unlimited — there is no percentage of infinity
}

export interface Charge {
  basePaise: number | null;
  excessSeats: number;
  seatsPaise: number | null;
  subtotalPaise: number | null;
  gstPaise: number | null;
  totalPaise: number | null;
  // True when any component is unpriced, so the caller shows "price not set"
  // rather than a number that looks measured.
  unpriced: boolean;
}

const TABLE_MISSING = new Set(["42P01", "PGRST205", "PGRST106"]);

function mapPlan(r: Record<string, unknown>): Plan {
  return {
    tier: r.tier as string,
    name: (r.name as string) ?? (r.tier as string),
    basePricePaise: r.base_price_paise === null || r.base_price_paise === undefined ? null : Number(r.base_price_paise),
    pricePerSeatPaise: r.price_per_seat_paise === null || r.price_per_seat_paise === undefined ? null : Number(r.price_per_seat_paise),
    includedSeats: Number(r.included_seats ?? 0),
    maxNumbers: r.max_numbers === null || r.max_numbers === undefined ? null : Number(r.max_numbers),
    maxMessagesMonth: r.max_messages_month === null || r.max_messages_month === undefined ? null : Number(r.max_messages_month),
    features: (r.features as string[]) ?? [],
  };
}

export interface PlanRead { plans: Plan[]; available: boolean }

// Table missing = migration 0084 not applied yet, which is a deployment step
// and means "no plans"; any other error is an incident and must not be reported
// as an empty catalogue, because that is indistinguishable from a real answer.
export async function listPlans(): Promise<PlanRead> {
  const { data, error } = await serviceDb().from("wa_plans").select("*").order("sort", { ascending: true });
  if (error) {
    if (TABLE_MISSING.has(error.code)) return { plans: [], available: false };
    throw new Error(`plan catalogue unavailable: ${error.message}`);
  }
  return { plans: (data ?? []).map(r => mapPlan(r as Record<string, unknown>)), available: true };
}

// One limit, against one number. `limit === null` means unlimited, and an
// unlimited limit is never exceeded and has no percentage.
export function limitState(used: number, limit: number | null): LimitState {
  if (limit === null) return { used, limit: null, exceeded: false, pctUsed: null };
  return {
    used,
    limit,
    exceeded: used > limit,
    pctUsed: limit === 0 ? 100 : Math.round((used / limit) * 100),
  };
}

/**
 * What this tenant's month costs, in paise.
 *
 * base + (seats above the included allowance × per-seat rate), then GST on the
 * subtotal. Integer arithmetic start to finish; the only division is the GST
 * rounding.
 *
 * The tax is the rounded quantity and the total is derived from it, because the
 * tax is what appears as a line on an invoice — so it should be the number that
 * was rounded, not a number back-computed from a rounded total.
 *
 * Note this is a presentational choice, not a correctness one: the subtotal is
 * an integer and rounding is translation-invariant over integers, so
 * round(subtotal × 1.18) is identically subtotal + round(subtotal × 0.18).
 * An earlier version of this comment claimed the ordering was what made the
 * lines add up. It is not — they add up either way, and a mutation test proved
 * the claim vacuous.
 */
export function monthlyCharge(plan: Plan | null, seats: number): Charge {
  const none: Charge = {
    basePaise: null, excessSeats: 0, seatsPaise: null,
    subtotalPaise: null, gstPaise: null, totalPaise: null, unpriced: true,
  };
  if (!plan) return none;

  const excessSeats = Math.max(0, seats - plan.includedSeats);
  // Unpriced if the base is unset, or if there are seats to charge for and no
  // seat rate. A tier with no excess seats does not need a seat rate to be
  // fully priced.
  const unpriced = plan.basePricePaise === null || (excessSeats > 0 && plan.pricePerSeatPaise === null);
  if (unpriced) return { ...none, excessSeats };

  const basePaise = plan.basePricePaise as number;
  const seatsPaise = excessSeats * (plan.pricePerSeatPaise ?? 0);
  const subtotalPaise = basePaise + seatsPaise;
  const gstPaise = Math.round((subtotalPaise * GST_PCT) / 100);
  return {
    basePaise, excessSeats, seatsPaise, subtotalPaise, gstPaise,
    totalPaise: subtotalPaise + gstPaise,
    unpriced: false,
  };
}


// ── Editing the catalogue ─────────────────────────────────────────────────────
//
// Until now the catalogue was read-only in the portal: 0084 seeded three tiers
// with NULL prices and there was no way to set one without opening the SQL
// editor. That is why all three tiers are still unpriced — not an oversight, a
// missing screen. You cannot invoice anybody for a plan that has no price.
//
// Only the commercial fields are editable. `tier` is the primary key AND the
// value stored on tenants.plan, so renaming it would orphan every business on
// it — the plans screen already has a "points at a tier that is not in the
// catalogue" warning for exactly that, and this is where that would come from.
// Tiers are added and removed by migration, deliberately, because doing so is a
// schema-shaped decision rather than an afternoon's edit.

export interface PlanPatch {
  name?: string;
  basePricePaise?: number | null;
  pricePerSeatPaise?: number | null;
  includedSeats?: number;
  maxNumbers?: number | null;
  maxMessagesMonth?: number | null;
  features?: string[];
  active?: boolean;
}

/**
 * Parse money a person typed, in RUPEES, into paise.
 *
 * Returns undefined for "leave it alone" and null for "unset this". Those are
 * three different outcomes and collapsing any two of them is how a tier gets
 * silently priced at zero — which the whole codebase is careful to distinguish
 * from unpriced (0084's column comment says so at length).
 */
export function rupeesToPaise(raw: string | number | null | undefined): number | null | undefined {
  if (raw === undefined) return undefined;
  if (raw === null) return null;
  const s = String(raw).trim().replace(/[₹,\s]/g, "");
  if (s === "") return null;                       // cleared the field = unpriced
  if (!/^\d+(\.\d{1,2})?$/.test(s)) return undefined;   // not a number — caller rejects
  // Rounded, not truncated. 19.99 * 100 is 1998.9999999999998 in IEEE-754, so
  // Math.trunc gives 1998 — ₹19.98 for a price somebody entered as ₹19.99, on
  // every invoice, forever, with nothing anywhere to notice a single paisa.
  // (Verified: 4.35, 0.29, 1.13 and 2.675 do the same. 12.35 does NOT, which is
  // why picking a plausible-looking example to test with is not good enough.)
  return Math.round(Number(s) * 100);
}

const nonNegInt = (v: unknown): number | null | undefined => {
  if (v === undefined) return undefined;
  if (v === null || v === "") return null;
  const n = Number(v);
  return Number.isInteger(n) && n >= 0 ? n : undefined;
};

/** What is wrong with this patch, or null when it is fine. */
export function planPatchProblem(patch: PlanPatch): string | null {
  if (patch.name !== undefined && !patch.name.trim()) return "A plan needs a name";
  if (patch.name !== undefined && patch.name.trim().length > 60) return "That name is too long (60 characters)";
  for (const [label, v] of [["Base price", patch.basePricePaise], ["Per-seat price", patch.pricePerSeatPaise]] as const) {
    if (v === undefined || v === null) continue;
    if (!Number.isInteger(v) || v < 0) return `${label} must be a whole amount, not negative`;
    // An absurdity ceiling at ₹10,00,000/month, not a business rule and NOT a
    // reliable 100x-typo detector: entering paise into a field labelled rupees
    // turns ₹2,999 into ₹2,99,900, which is under this and is also a plausible
    // enterprise price. Nothing can tell those apart, so this only catches the
    // genuinely absurd and the screen shows the rupee figure back for the rest.
    if (v > 100_000_000) return `${label} looks wrong — that is over ₹10,00,000 a month`;
  }
  if (patch.includedSeats !== undefined && (!Number.isInteger(patch.includedSeats) || patch.includedSeats < 1)) {
    return "Included seats must be at least 1";
  }
  for (const [label, v] of [["Numbers", patch.maxNumbers], ["Monthly messages", patch.maxMessagesMonth]] as const) {
    if (v === undefined || v === null) continue;   // null = unlimited, on purpose
    if (!Number.isInteger(v) || v < 0) return `${label} must be a whole number, or blank for unlimited`;
  }
  return null;
}

/**
 * Update one tier. Returns the row as it now stands.
 *
 * Only keys actually present in `patch` are written, so a screen that edits one
 * field cannot blank the others by omitting them.
 */
export async function savePlan(tier: string, patch: PlanPatch): Promise<Plan> {
  const t = (tier || "").trim().toLowerCase();
  if (!t) throw new Error("Which tier?");
  const problem = planPatchProblem(patch);
  if (problem) throw new Error(problem);

  const row: Record<string, unknown> = {};
  if (patch.name !== undefined) row.name = patch.name.trim();
  if (patch.basePricePaise !== undefined) row.base_price_paise = patch.basePricePaise;
  if (patch.pricePerSeatPaise !== undefined) row.price_per_seat_paise = patch.pricePerSeatPaise;
  if (patch.includedSeats !== undefined) row.included_seats = patch.includedSeats;
  if (patch.maxNumbers !== undefined) row.max_numbers = patch.maxNumbers;
  if (patch.maxMessagesMonth !== undefined) row.max_messages_month = patch.maxMessagesMonth;
  if (patch.features !== undefined) row.features = patch.features;
  if (patch.active !== undefined) row.active = patch.active;
  if (!Object.keys(row).length) throw new Error("Nothing to change");

  const { data, error } = await serviceDb().from("wa_plans").update(row).eq("tier", t).select().single();
  if (error) {
    if (TABLE_MISSING.has(error.code)) throw new Error("Plans are not set up — apply 0084_plans.sql");
    throw new Error(`Could not save the plan: ${error.message}`);
  }
  if (!data) throw new Error(`There is no "${t}" tier`);
  return mapPlan(data as Record<string, unknown>);
}

export { nonNegInt };

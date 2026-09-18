// Plans, limits, and what a tenant's month costs.
//
// Money is handled in PAISE as integers throughout. It is converted to rupees
// only when rendered. Every function here that returns an amount returns paise,
// and says so in its name or its type, because a mixed-unit money helper is how
// a factor of 100 reaches an invoice.

import { db } from "./supabase";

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
  const { data, error } = await db().from("wa_plans").select("*").order("sort", { ascending: true });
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

// Paise to a rupee string. The ONLY place a divide-by-100 happens.
export function rupees(paise: number | null): string {
  if (paise === null) return "—";
  const neg = paise < 0;
  const abs = Math.abs(paise);
  const whole = Math.floor(abs / 100);
  const pence = abs % 100;
  const grouped = whole.toLocaleString("en-IN");
  return `${neg ? "-" : ""}₹${grouped}${pence ? `.${String(pence).padStart(2, "0")}` : ""}`;
}

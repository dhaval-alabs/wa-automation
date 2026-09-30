// Where the money is, and where it is leaking.
//
// ── This is an ESTIMATE, and the page must say so ──────────────────────────
//
// Nothing has been invoiced. There is no payment provider wired, so every
// figure here is "what these accounts would pay at today's list prices", not
// what anybody has paid. The plans screen already carries that warning and
// this carries it too, because an MRR number that looks like cash in the bank
// is the single most misleading thing an owner console can show.
//
// Pure functions over rows the caller has already read, so every boundary
// (a tenant on a deleted plan, a trial with no end date, a cancelled account
// still pointing at a paid tier) is testable without a database.

export interface RevTenant {
  id: string;
  name: string;
  status: "active" | "trialing" | "grace" | "suspended" | "cancelled";
  plan: string | null;
  createdAt: string;
  trialEndsAt: string | null;
  renewsAt: string | null;
  deletedAt: string | null;
}

export interface RevPlan {
  tier: string;
  name: string;
  // PAISE, matching ownerplans.Plan. Integer money throughout; the page
  // divides by 100 at the very edge. Doing arithmetic in rupees invites the
  // float errors that make an MRR total disagree with the sum of its rows.
  //
  // null = not priced yet, which is NOT the same as free and is counted and
  // reported separately (see unpricedPaying).
  basePricePaise: number | null;
}

/**
 * Does this account contribute to MRR?
 *
 * Only `active` and `grace`. A trial is not revenue however healthy it looks,
 * and a suspended or cancelled account is revenue that has already stopped —
 * counting either is how a dashboard reports growth through a churn event.
 * A deleted workspace contributes nothing whatever its status says.
 */
export function isPaying(t: RevTenant): boolean {
  if (t.deletedAt) return false;
  return t.status === "active" || t.status === "grace";
}

/**
 * Monthly value of one account at list price, in PAISE.
 *
 * Base price only — excess-seat charges are deliberately left out. Seats vary
 * per account and are read from a different table; including them here would
 * make this function need a database and stop being testable, for a component
 * that is zero on every tier where included seats cover the team. The page
 * says "base" so the number is not mistaken for an invoice total.
 */
export function tenantMrrPaise(t: RevTenant, planByTier: Map<string, RevPlan>): number {
  if (!isPaying(t) || !t.plan) return 0;
  const p = planByTier.get(t.plan);
  return p?.basePricePaise && p.basePricePaise > 0 ? p.basePricePaise : 0;
}

export interface PlanRevenue {
  tier: string;
  name: string;
  paying: number;
  /** PAISE. */
  mrrPaise: number;
  sharePct: number;
}

export interface Lifecycle {
  signedUp: number;
  onTrial: number;
  paying: number;
  lapsed: number;
}

export interface RevenueSummary {
  /** PAISE. */
  mrrPaise: number;
  payingCount: number;
  /** PAISE. */
  arpuPaise: number;
  /** Signups that reached a paying state, as a whole-number percent. */
  trialToPaidPct: number;
  trialToPaidOf: number;
  atRisk: number;
  byPlan: PlanRevenue[];
  lifecycle: Lifecycle;
  /** Accounts pointing at a tier that no longer exists in the catalogue. */
  orphanedPlans: number;
  /** Paying accounts whose tier has no price set. */
  unpricedPaying: number;
}

/**
 * At risk = money that has already stopped arriving, or is about to.
 *
 * Suspended and grace are the obvious two. A LAPSED TRIAL counts as well —
 * an account whose trial end date has passed while it is still marked
 * `trialing` is one nobody converted and nobody chased, and it is invisible
 * in every other tile on the page.
 */
export function isAtRisk(t: RevTenant, now: Date): boolean {
  if (t.deletedAt) return false;
  if (t.status === "suspended" || t.status === "grace") return true;
  if (t.status === "trialing" && t.trialEndsAt) {
    const ends = Date.parse(t.trialEndsAt);
    return Number.isFinite(ends) && ends < now.getTime();
  }
  return false;
}

export function summarise(
  tenants: RevTenant[],
  plans: RevPlan[],
  now: Date = new Date(),
): RevenueSummary {
  const byTier = new Map(plans.map(p => [p.tier, p]));
  const live = tenants.filter(t => !t.deletedAt);

  const paying = live.filter(isPaying);
  const mrrPaise = paying.reduce((sum, t) => sum + tenantMrrPaise(t, byTier), 0);

  // ARPU divides by the accounts that PAY, not by every account. Dividing by
  // the whole list would make each new trial look like a drop in revenue per
  // customer, which is the opposite of what a signup means.
  const arpuPaise = paying.length ? Math.round(mrrPaise / paying.length) : 0;

  // Conversion is measured against everyone who ever signed up, deleted
  // accounts included: they signed up, and excluding them would quietly
  // improve the rate every time somebody left.
  const signedUp = tenants.length;
  const everPaid = tenants.filter(t => t.status === "active" || t.status === "grace").length;
  const trialToPaidPct = signedUp ? Math.round((everPaid / signedUp) * 100) : 0;

  const byPlan: PlanRevenue[] = plans
    .map(p => {
      const rows = paying.filter(t => t.plan === p.tier);
      const planMrr = rows.reduce((s, t) => s + tenantMrrPaise(t, byTier), 0);
      return { tier: p.tier, name: p.name, paying: rows.length, mrrPaise: planMrr, sharePct: 0 };
    })
    .filter(r => r.paying > 0)
    .sort((a, b) => b.mrrPaise - a.mrrPaise);
  for (const r of byPlan) r.sharePct = mrrPaise > 0 ? Math.round((r.mrrPaise / mrrPaise) * 100) : 0;

  return {
    mrrPaise,
    payingCount: paying.length,
    arpuPaise,
    trialToPaidPct,
    trialToPaidOf: signedUp,
    atRisk: live.filter(t => isAtRisk(t, now)).length,
    byPlan,
    lifecycle: {
      signedUp,
      onTrial: live.filter(t => t.status === "trialing").length,
      paying: paying.length,
      lapsed: live.filter(t => t.status === "cancelled" || t.status === "suspended").length,
    },
    // Both are bookkeeping faults worth surfacing rather than absorbing: a
    // tenant on a deleted tier and a paying tenant on an unpriced one both
    // make MRR quietly too low, and neither shows up as an error anywhere.
    orphanedPlans: live.filter(t => !!t.plan && !byTier.has(t.plan)).length,
    unpricedPaying: paying.filter(t => {
      const p = t.plan ? byTier.get(t.plan) : null;
      return !!p && !(p.basePricePaise && p.basePricePaise > 0);
    }).length,
  };
}

export interface DayBucket { day: string; count: number }

/**
 * Signups per day over a window, with EVERY day present.
 *
 * Gaps are zeroes rather than missing keys, so a chart drawn from this has an
 * even time axis instead of compressing quiet weeks into nothing.
 */
export function signupsByDay(tenants: RevTenant[], days: number, now: Date = new Date()): DayBucket[] {
  const span = Math.max(1, Math.min(days, 365));
  const out: DayBucket[] = [];
  const counts = new Map<string, number>();

  for (const t of tenants) {
    const ms = Date.parse(t.createdAt);
    if (!Number.isFinite(ms)) continue;
    const key = new Date(ms).toISOString().slice(0, 10);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }

  const start = new Date(now);
  start.setUTCHours(0, 0, 0, 0);
  start.setUTCDate(start.getUTCDate() - (span - 1));
  for (let i = 0; i < span; i++) {
    const d = new Date(start);
    d.setUTCDate(start.getUTCDate() + i);
    const key = d.toISOString().slice(0, 10);
    out.push({ day: key, count: counts.get(key) ?? 0 });
  }
  return out;
}

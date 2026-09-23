// Make the billing dates mean something.
//
// ── What was broken ─────────────────────────────────────────────────────────
//
// 0084 gave tenants `trial_ends_at`, `grace_until` and `renews_at`, and 0084's
// status check gave them `trialing`, `grace`, `suspended` and `cancelled`.
// tenantMaySend() reads that status correctly, cronpasses.sendingTenants()
// filters on it correctly, and sendgate.ts has a test proving every sender
// checks it.
//
// Every part of that is right except the part that was never written: NOTHING
// EVER CHANGES THE STATUS. Grepping the three date columns finds owner screens,
// a "trials ending soon" counter and two mapping functions — display, all of
// it. The cron drains twenty-odd queues and touches none of them.
//
// So a trial does not end. It is set to expire on the 14th, the 14th passes,
// the tenant stays `trialing`, tenantMaySend() keeps returning true, and they
// broadcast for free forever. A grace period does not expire either: the whole
// point of `grace` is that it runs out, and it never did. The billing model
// was decoration on top of a gate nobody was closing.
//
// ── Why suspended, and not something softer ─────────────────────────────────
//
// `suspended` stops scheduled sending and nothing else. Inbound conversation
// still works, the portal still opens, no data is touched, and an owner flips
// it back in one click. It is the reversible state, which is what an automated
// sweep should be allowed to reach for.
//
// `cancelled` is not, semantically: it says the customer left. A sweep has no
// way to know that, so it never writes it.
//
// ── Why a trial goes straight to suspended, not to grace ────────────────────
//
// `grace` means "a payment failed and we are giving you a window before
// sending stops". It presumes a paying relationship. A trial that runs out
// never had one — there is no failed payment, just an offer that expired — so
// routing it through grace would invent a second free window on top of the
// free window that just ended.
//
// ── Why `renews_at` is REPORTED and not acted on ────────────────────────────
//
// The obvious fourth rule would be: active, renewal date passed, no payment
// recorded → grace. It is not here, and that is deliberate.
//
// Nothing in this product charges anybody yet. There is no payment provider,
// so there is no signal that a payment FAILED — only a date that has gone by.
// Those are different facts. Acting on the second would suspend a customer who
// paid by bank transfer while the owner had not got round to moving the date,
// and a billing sweep whose failure mode is "cuts off a paying customer" will
// be switched off within a week and never switched back on.
//
// So it surfaces as a report instead: the owner sees which renewals are past
// due and decides. When a payment provider exists, its webhook — which knows
// the difference — moves the tenant to `grace`, and this rule can expire it.

import { COMPANY_TENANT_ID, type Tenant } from "./tenant";

/** Who the audit trail credits these changes to. Not a person, and it shows. */
export const BILLING_ACTOR = "system:billing-sweep";

export interface DueTransition {
  to: "suspended";
  reason: string;
}

const past = (iso: string | null, now: Date): boolean => {
  if (!iso) return false;
  const t = Date.parse(iso);
  return Number.isFinite(t) && t <= now.getTime();
};

/**
 * What should happen to this tenant, if anything. Pure.
 *
 * Separate from the applying so every rule can be tested without a database,
 * and so the owner board can show what the sweep WOULD do before it runs.
 *
 * Returns null for anything it is not certain about — a `trialing` tenant with
 * no end date has an open-ended trial somebody granted on purpose, and
 * inventing a deadline for it is not this function's decision to make.
 */
export function dueTransition(t: Tenant, now = new Date()): DueTransition | null {
  // The company runs the portal. updateTenant() refuses to suspend it and this
  // agrees rather than relying on that refusal, so the sweep never generates a
  // transition it knows will be rejected — an error on every tick reads as a
  // broken sweep and gets muted.
  if (t.id === COMPANY_TENANT_ID) return null;

  // A workspace already on its way out. 0096 owns that lifecycle; two systems
  // writing status on the same row is how a cancelled tenant comes back as
  // suspended.
  if (t.deletedAt) return null;

  if (t.status === "trialing" && past(t.trialEndsAt, now)) {
    return { to: "suspended", reason: `trial ended ${t.trialEndsAt}` };
  }
  if (t.status === "grace" && past(t.graceUntil, now)) {
    return { to: "suspended", reason: `grace period ended ${t.graceUntil}` };
  }
  return null;
}

/**
 * Renewals that have gone by on a tenant nobody has suspended.
 *
 * Reported, never acted on — see the header. This is the owner's bookkeeping
 * queue, not a dunning rule.
 */
export function overdueRenewal(t: Tenant, now = new Date()): boolean {
  if (t.id === COMPANY_TENANT_ID || t.deletedAt) return false;
  return t.status === "active" && past(t.renewsAt, now);
}

export interface SweepResult {
  applied: { tenantId: string; name: string; from: Tenant["status"]; to: string; reason: string }[];
  overdue: { tenantId: string; name: string; renewsAt: string | null }[];
  failed: { tenantId: string; error: string }[];
}

/**
 * Run the sweep. Called once per cron tick.
 *
 * Goes through updateTenant() rather than writing the column directly, so each
 * change inherits the company guard and lands in tenant_audit with a before
 * and after. A status change nobody can account for later is worse than no
 * status change.
 *
 * One tenant failing does not stop the rest: the failures come back in the
 * result so the caller can log them, because a sweep that aborts halfway
 * leaves the register in a state that depends on alphabetical order.
 */
export async function advanceBilling(now = new Date()): Promise<SweepResult> {
  const { listTenants } = await import("./tenant");
  const { updateTenant } = await import("./tenantadmin");

  const result: SweepResult = { applied: [], overdue: [], failed: [] };
  const tenants = await listTenants();

  for (const t of tenants) {
    if (overdueRenewal(t, now)) {
      result.overdue.push({ tenantId: t.id, name: t.name, renewsAt: t.renewsAt });
    }
    const due = dueTransition(t, now);
    if (!due) continue;
    try {
      await updateTenant(t.id, { status: due.to }, BILLING_ACTOR);
      result.applied.push({ tenantId: t.id, name: t.name, from: t.status, to: due.to, reason: due.reason });
      console.log(JSON.stringify({ tag: "billing_sweep", tenant: t.name, from: t.status, to: due.to, reason: due.reason }));
    } catch (e) {
      result.failed.push({ tenantId: t.id, error: e instanceof Error ? e.message : String(e) });
    }
  }
  return result;
}

/**
 * How the overdue renewals read on the health board.
 *
 * A warning, not a failure: an overdue renewal is somebody's afternoon, not an
 * outage, and a red row for a bookkeeping task teaches people to ignore red
 * rows.
 */
export function describeOverdue(overdue: SweepResult["overdue"], now = new Date()): string {
  const days = (iso: string | null) =>
    iso ? Math.floor((now.getTime() - Date.parse(iso)) / 86_400_000) : 0;
  const named = overdue
    .map(o => `${o.name} (${days(o.renewsAt)}d)`)
    .join(", ");
  return `${overdue.length} tenant(s) are past their renewal date and still active: ${named}. ` +
    `Nothing is charging yet, so this is not a failed payment — the sweep will not suspend them. ` +
    `Take the payment and move renews_at, or set the tenant to 'grace' to start the countdown.`;
}

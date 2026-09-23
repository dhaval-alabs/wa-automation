// The billing dates did nothing.
//
// 0084 gave tenants trial_ends_at, grace_until and renews_at, and a status
// check with `trialing`, `grace` and `suspended`. tenantMaySend() reads the
// status correctly, sendingTenants() filters on it correctly, and sendgate.ts
// proves every sender consults it. The missing piece was the one nobody wrote:
// nothing ever CHANGED the status. Grepping those three columns finds owner
// screens, a counter and two mapping functions — display, all of it.
//
// So a trial set to expire on the 14th stayed `trialing` on the 15th, and the
// tenant broadcast free forever. This is the sweep that closes it.
//
// Most of these tests are about what it must NOT do. A billing sweep whose
// failure mode is "cut off a paying customer" gets switched off in a week and
// never switched back on, so the restraint is the load-bearing part.
import { describe, it, expect } from "vitest";
import { dueTransition, overdueRenewal, describeOverdue } from "../billingsweep";
import { COMPANY_TENANT_ID, type Tenant } from "../tenant";

const NOW = new Date("2026-09-23T12:00:00Z");
const ago = (days: number) => new Date(NOW.getTime() - days * 86_400_000).toISOString();
const ahead = (days: number) => new Date(NOW.getTime() + days * 86_400_000).toISOString();

const tenant = (over: Partial<Tenant> = {}): Tenant => ({
  id: "22222222-2222-2222-2222-222222222222",
  name: "A Customer",
  slug: "a-customer",
  status: "active",
  createdAt: ago(90),
  plan: "growth",
  trialEndsAt: null,
  renewsAt: null,
  graceUntil: null,
  gstin: null,
  deletedAt: null,
  purgeAfter: null,
  ...over,
});

describe("what the sweep acts on", () => {
  it("suspends a trial that has ended", () => {
    const t = tenant({ status: "trialing", trialEndsAt: ago(1) });
    expect(dueTransition(t, NOW)).toMatchObject({ to: "suspended" });
    expect(dueTransition(t, NOW)!.reason).toMatch(/trial ended/);
  });

  it("suspends a grace period that has run out", () => {
    // The entire point of `grace` is that it expires. It never did.
    const t = tenant({ status: "grace", graceUntil: ago(1) });
    expect(dueTransition(t, NOW)).toMatchObject({ to: "suspended" });
    expect(dueTransition(t, NOW)!.reason).toMatch(/grace period ended/);
  });

  it("acts the moment the date is reached, not a day later", () => {
    expect(dueTransition(tenant({ status: "trialing", trialEndsAt: NOW.toISOString() }), NOW)).not.toBeNull();
  });

  it("only ever reaches for `suspended`", () => {
    // Reversible, and stops scheduled sending only. `cancelled` says the
    // customer left, which a sweep has no way to know.
    for (const t of [
      tenant({ status: "trialing", trialEndsAt: ago(30) }),
      tenant({ status: "grace", graceUntil: ago(30) }),
    ]) {
      expect(dueTransition(t, NOW)!.to).toBe("suspended");
    }
  });
});

describe("what it refuses to touch", () => {
  it("leaves a trial that has not ended yet", () => {
    expect(dueTransition(tenant({ status: "trialing", trialEndsAt: ahead(3) }), NOW)).toBeNull();
  });

  it("leaves a trial with no end date — somebody granted that on purpose", () => {
    // Inventing a deadline for an open-ended trial is not this function's
    // decision to make.
    expect(dueTransition(tenant({ status: "trialing", trialEndsAt: null }), NOW)).toBeNull();
  });

  it("leaves a grace period with no end date", () => {
    expect(dueTransition(tenant({ status: "grace", graceUntil: null }), NOW)).toBeNull();
  });

  it("never suspends the company — it runs the portal", () => {
    // updateTenant() refuses this too, but generating a transition that is
    // guaranteed to be rejected means an error on every tick, and an error on
    // every tick gets muted.
    const t = tenant({ id: COMPANY_TENANT_ID, status: "trialing", trialEndsAt: ago(60) });
    expect(dueTransition(t, NOW)).toBeNull();
  });

  it("never touches a workspace already being deleted", () => {
    // 0096 owns that lifecycle. Two systems writing status on one row is how a
    // cancelled tenant comes back as suspended.
    const t = tenant({ status: "trialing", trialEndsAt: ago(10), deletedAt: ago(2) });
    expect(dueTransition(t, NOW)).toBeNull();
  });

  it("leaves a tenant that is already suspended or cancelled alone", () => {
    expect(dueTransition(tenant({ status: "suspended", trialEndsAt: ago(10) }), NOW)).toBeNull();
    expect(dueTransition(tenant({ status: "cancelled", graceUntil: ago(10) }), NOW)).toBeNull();
  });

  it("ignores a malformed date rather than treating it as expired", () => {
    // Date.parse of rubbish is NaN, and NaN <= now is false — but only because
    // the comparison is written that way round. Worth pinning.
    expect(dueTransition(tenant({ status: "trialing", trialEndsAt: "not a date" }), NOW)).toBeNull();
    expect(dueTransition(tenant({ status: "trialing", trialEndsAt: "" }), NOW)).toBeNull();
  });
});

describe("the renewal date, which is reported and never acted on", () => {
  it("does NOT suspend an active tenant whose renewal has passed", () => {
    // The rule that looks obvious and is wrong. Nothing charges anybody yet, so
    // a passed renewal date is not a failed payment — it is a date somebody has
    // not moved. Acting on it would suspend a customer who paid by bank
    // transfer while the owner was on leave.
    const t = tenant({ status: "active", renewsAt: ago(45) });
    expect(dueTransition(t, NOW)).toBeNull();
    expect(overdueRenewal(t, NOW)).toBe(true);
  });

  it("does not report a renewal that is still in the future", () => {
    expect(overdueRenewal(tenant({ status: "active", renewsAt: ahead(10) }), NOW)).toBe(false);
  });

  it("does not report tenants that are not active", () => {
    for (const status of ["trialing", "grace", "suspended", "cancelled"] as const) {
      expect(overdueRenewal(tenant({ status, renewsAt: ago(10) }), NOW), status).toBe(false);
    }
  });

  it("does not report the company or a deleted workspace", () => {
    expect(overdueRenewal(tenant({ id: COMPANY_TENANT_ID, renewsAt: ago(10) }), NOW)).toBe(false);
    expect(overdueRenewal(tenant({ renewsAt: ago(10), deletedAt: ago(1) }), NOW)).toBe(false);
  });

  it("describes it as bookkeeping, not as an outage", () => {
    const text = describeOverdue([{ tenantId: "x", name: "A Customer", renewsAt: ago(12) }], NOW);
    expect(text).toMatch(/A Customer \(12d\)/);
    expect(text).toMatch(/not a failed payment/);
    expect(text).toMatch(/will not suspend/);
    expect(text).toMatch(/grace/);            // says what to do to start the clock
  });
});

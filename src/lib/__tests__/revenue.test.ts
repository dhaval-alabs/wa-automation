// The money view.
//
// Every number here is an estimate at list price, and the danger of an
// estimate is that it looks measured. These tests pin the judgement calls —
// who counts as paying, what "at risk" means, what happens to an account on
// a tier nobody priced — because those are the decisions that make an MRR
// figure honest or not.
import { describe, it, expect } from "vitest";
import {
  isPaying, isAtRisk, tenantMrrPaise, summarise, signupsByDay,
  type RevTenant, type RevPlan,
} from "@/lib/revenue";

const T = (p: Partial<RevTenant> = {}): RevTenant => ({
  id: "t1", name: "Acme", status: "active", plan: "growth",
  createdAt: "2026-09-01T10:00:00.000Z",
  trialEndsAt: null, renewsAt: null, deletedAt: null, ...p,
});

const PLANS: RevPlan[] = [
  { tier: "trial", name: "Trial", basePricePaise: 0 },
  { tier: "starter", name: "Starter", basePricePaise: 199_900 },   // ₹1,999
  { tier: "growth", name: "Growth", basePricePaise: 599_900 },     // ₹5,999
  { tier: "scale", name: "Scale", basePricePaise: null },          // unpriced
];
const byTier = new Map(PLANS.map(p => [p.tier, p]));
const NOW = new Date("2026-09-30T12:00:00.000Z");

describe("isPaying", () => {
  it("counts active", () => expect(isPaying(T({ status: "active" }))).toBe(true));

  it("counts grace — a failed payment is still a customer", () => {
    expect(isPaying(T({ status: "grace" }))).toBe(true);
  });

  it("does NOT count a trial, however healthy", () => {
    expect(isPaying(T({ status: "trialing" }))).toBe(false);
  });

  it("does NOT count suspended or cancelled — that revenue has stopped", () => {
    expect(isPaying(T({ status: "suspended" }))).toBe(false);
    expect(isPaying(T({ status: "cancelled" }))).toBe(false);
  });

  it("a deleted workspace never counts, whatever its status says", () => {
    expect(isPaying(T({ status: "active", deletedAt: "2026-09-20T00:00:00Z" }))).toBe(false);
  });
});

describe("tenantMrrPaise", () => {
  it("is the tier's base price", () => {
    expect(tenantMrrPaise(T({ plan: "growth" }), byTier)).toBe(599_900);
  });

  it("is zero for an unpriced tier — not a guess, and not a crash", () => {
    expect(tenantMrrPaise(T({ plan: "scale" }), byTier)).toBe(0);
  });

  it("is zero for a tier that no longer exists", () => {
    expect(tenantMrrPaise(T({ plan: "ghost" }), byTier)).toBe(0);
  });

  it("is zero for an account with no plan at all", () => {
    expect(tenantMrrPaise(T({ plan: null }), byTier)).toBe(0);
  });

  it("is zero for a trial on a priced tier", () => {
    expect(tenantMrrPaise(T({ status: "trialing", plan: "growth" }), byTier)).toBe(0);
  });
});

describe("isAtRisk", () => {
  it("suspended is at risk", () => expect(isAtRisk(T({ status: "suspended" }), NOW)).toBe(true));
  it("grace is at risk", () => expect(isAtRisk(T({ status: "grace" }), NOW)).toBe(true));

  it("a LAPSED trial is at risk — nobody converted it and nobody chased it", () => {
    expect(isAtRisk(T({ status: "trialing", trialEndsAt: "2026-09-01T00:00:00Z" }), NOW)).toBe(true);
  });

  it("a trial still running is not", () => {
    expect(isAtRisk(T({ status: "trialing", trialEndsAt: "2026-10-15T00:00:00Z" }), NOW)).toBe(false);
  });

  it("a trial with no end date is not — an open-ended trial is deliberate", () => {
    expect(isAtRisk(T({ status: "trialing", trialEndsAt: null }), NOW)).toBe(false);
  });

  it("a healthy paying account is not", () => {
    expect(isAtRisk(T({ status: "active" }), NOW)).toBe(false);
  });

  it("a deleted account is not at risk — it has already gone", () => {
    expect(isAtRisk(T({ status: "suspended", deletedAt: "2026-09-02T00:00:00Z" }), NOW)).toBe(false);
  });
});

describe("summarise", () => {
  it("adds up only the paying accounts", () => {
    const s = summarise([
      T({ id: "a", status: "active", plan: "growth" }),
      T({ id: "b", status: "active", plan: "starter" }),
      T({ id: "c", status: "trialing", plan: "growth" }),
    ], PLANS, NOW);
    expect(s.mrrPaise).toBe(599_900 + 199_900);
    expect(s.payingCount).toBe(2);
  });

  it("ARPU divides by PAYING accounts, not by everyone", () => {
    // Dividing by all accounts would make every new trial look like a drop
    // in revenue per customer, which is the opposite of what a signup means.
    const s = summarise([
      T({ id: "a", status: "active", plan: "growth" }),
      T({ id: "b", status: "trialing", plan: "growth" }),
      T({ id: "c", status: "trialing", plan: "growth" }),
    ], PLANS, NOW);
    expect(s.arpuPaise).toBe(599_900);
  });

  it("ARPU is zero with no payers, not NaN", () => {
    const s = summarise([T({ status: "trialing" })], PLANS, NOW);
    expect(s.arpuPaise).toBe(0);
  });

  it("an empty platform produces zeroes, not NaN or a crash", () => {
    const s = summarise([], PLANS, NOW);
    expect(s.mrrPaise).toBe(0);
    expect(s.arpuPaise).toBe(0);
    expect(s.trialToPaidPct).toBe(0);
    expect(s.byPlan).toEqual([]);
  });

  it("conversion counts deleted accounts in the denominator", () => {
    // They did sign up. Excluding them would improve the rate every time
    // somebody left, which is exactly backwards.
    const s = summarise([
      T({ id: "a", status: "active" }),
      T({ id: "b", status: "cancelled", deletedAt: "2026-09-10T00:00:00Z" }),
      T({ id: "c", status: "trialing" }),
      T({ id: "d", status: "trialing" }),
    ], PLANS, NOW);
    expect(s.trialToPaidOf).toBe(4);
    expect(s.trialToPaidPct).toBe(25);
  });

  it("reports paying accounts on an UNPRICED tier separately", () => {
    // They pay nothing toward MRR and nothing else would say why.
    const s = summarise([T({ status: "active", plan: "scale" })], PLANS, NOW);
    expect(s.mrrPaise).toBe(0);
    expect(s.unpricedPaying).toBe(1);
  });

  it("reports accounts pointing at a tier that no longer exists", () => {
    const s = summarise([T({ status: "active", plan: "ghost" })], PLANS, NOW);
    expect(s.orphanedPlans).toBe(1);
  });

  it("by-plan shares add to 100 when there is revenue", () => {
    const s = summarise([
      T({ id: "a", status: "active", plan: "growth" }),
      T({ id: "b", status: "active", plan: "starter" }),
    ], PLANS, NOW);
    expect(s.byPlan.map(r => r.tier)).toEqual(["growth", "starter"]);   // biggest first
    expect(s.byPlan.reduce((n, r) => n + r.sharePct, 0)).toBe(100);
  });

  it("by-plan omits tiers nobody is on", () => {
    const s = summarise([T({ status: "active", plan: "growth" })], PLANS, NOW);
    expect(s.byPlan).toHaveLength(1);
  });

  it("lifecycle counts each state once", () => {
    const s = summarise([
      T({ id: "a", status: "active" }),
      T({ id: "b", status: "trialing" }),
      T({ id: "c", status: "trialing" }),
      T({ id: "d", status: "cancelled" }),
    ], PLANS, NOW);
    expect(s.lifecycle).toEqual({ signedUp: 4, onTrial: 2, paying: 1, lapsed: 1 });
  });
});

describe("signupsByDay", () => {
  it("returns one bucket per day, gaps filled with zero", () => {
    const b = signupsByDay([T({ createdAt: "2026-09-30T08:00:00Z" })], 7, NOW);
    expect(b).toHaveLength(7);
    expect(b[6]).toEqual({ day: "2026-09-30", count: 1 });
    expect(b[0].count).toBe(0);
  });

  it("buckets several signups on the same day together", () => {
    const b = signupsByDay([
      T({ id: "a", createdAt: "2026-09-29T01:00:00Z" }),
      T({ id: "b", createdAt: "2026-09-29T23:00:00Z" }),
    ], 3, NOW);
    expect(b.find(x => x.day === "2026-09-29")?.count).toBe(2);
  });

  it("ignores signups outside the window rather than piling them on the edge", () => {
    const b = signupsByDay([T({ createdAt: "2026-01-01T00:00:00Z" })], 7, NOW);
    expect(b.reduce((n, x) => n + x.count, 0)).toBe(0);
  });

  it("survives an unparseable date", () => {
    const b = signupsByDay([T({ createdAt: "not a date" })], 3, NOW);
    expect(b).toHaveLength(3);
    expect(b.reduce((n, x) => n + x.count, 0)).toBe(0);
  });

  it("days are in ascending order and contiguous", () => {
    const b = signupsByDay([], 30, NOW);
    for (let i = 1; i < b.length; i++) {
      const prev = Date.parse(b[i - 1].day + "T00:00:00Z");
      const cur = Date.parse(b[i].day + "T00:00:00Z");
      expect(cur - prev).toBe(86_400_000);
    }
  });

  it("clamps an absurd window instead of building a million buckets", () => {
    expect(signupsByDay([], 100_000, NOW)).toHaveLength(365);
    expect(signupsByDay([], 0, NOW)).toHaveLength(1);
  });
});

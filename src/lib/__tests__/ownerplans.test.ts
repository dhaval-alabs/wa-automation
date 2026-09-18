// Plans, limits and money.
//
// The money tests are exact-integer assertions on purpose. Everything here is
// paise as integers precisely so that no assertion needs a tolerance — the
// moment a test reads `toBeCloseTo`, a float has crept in and the invoice is
// already wrong by an amount that grows with the seat count.
//
// The other half is the null semantics, which carry real meaning here and in
// opposite directions: a null LIMIT means unlimited, a null PRICE means unset.
// Collapsing either to zero produces a confident wrong answer — an enterprise
// tenant silently capped, or ₹0 of revenue reported as measured.
import { describe, it, expect } from "vitest";
import { limitState, monthlyCharge, rupees, GST_PCT, type Plan } from "../ownerplans";

const plan = (over: Partial<Plan> = {}): Plan => ({
  tier: "growth", name: "Growth",
  basePricePaise: 499900,          // ₹4,999
  pricePerSeatPaise: 49900,        // ₹499
  includedSeats: 10,
  maxNumbers: 5,
  maxMessagesMonth: 50000,
  features: [],
  ...over,
});

describe("limits", () => {
  it("counts usage against a finite limit", () => {
    expect(limitState(3, 5)).toEqual({ used: 3, limit: 5, exceeded: false, pctUsed: 60 });
  });

  it("flags exceeded only ABOVE the limit, not at it", () => {
    expect(limitState(5, 5).exceeded).toBe(false);
    expect(limitState(6, 5).exceeded).toBe(true);
  });

  it("treats a null limit as unlimited — never exceeded, no percentage", () => {
    // The enterprise tier. A sentinel or a zero default here caps the customer
    // paying the most, silently.
    const s = limitState(1_000_000, null);
    expect(s.exceeded).toBe(false);
    expect(s.limit).toBeNull();
    expect(s.pctUsed).toBeNull();
  });

  it("does not divide by zero on a zero limit", () => {
    expect(limitState(0, 0).pctUsed).toBe(100);
    expect(Number.isFinite(limitState(3, 0).pctUsed as number)).toBe(true);
  });
});

describe("monthly charge", () => {
  it("is the base alone when seats are within the allowance", () => {
    const c = monthlyCharge(plan(), 7);
    expect(c.excessSeats).toBe(0);
    expect(c.seatsPaise).toBe(0);
    expect(c.subtotalPaise).toBe(499900);
    expect(c.gstPaise).toBe(89982);            // 18% of 499900, exactly
    expect(c.totalPaise).toBe(589882);
    expect(c.unpriced).toBe(false);
  });

  it("charges only seats ABOVE the included allowance", () => {
    const c = monthlyCharge(plan(), 13);       // 10 included, 3 excess
    expect(c.excessSeats).toBe(3);
    expect(c.seatsPaise).toBe(149700);         // 3 × ₹499
    expect(c.subtotalPaise).toBe(649600);      // ₹4,999 + ₹1,497
    expect(c.gstPaise).toBe(116928);           // 18% of 649600, exactly
    expect(c.totalPaise).toBe(766528);
  });

  it("charges nothing extra at exactly the allowance boundary", () => {
    expect(monthlyCharge(plan(), 10).excessSeats).toBe(0);
    expect(monthlyCharge(plan(), 11).excessSeats).toBe(1);
  });

  it("subtotal plus GST always equals total, exactly", () => {
    // An invoice whose lines do not add up is a dispute, however small.
    //
    // This holds structurally rather than by choosing an order of operations:
    // the subtotal is an integer and rounding is translation-invariant over
    // integers, so rounding the tax and rounding the total give the same
    // answer. Asserted anyway, because it is the property an invoice depends on
    // and it would stop holding the moment a non-integer entered the chain.
    for (const seats of [0, 1, 9, 10, 11, 17, 33, 101, 999]) {
      const c = monthlyCharge(plan(), seats);
      expect(c.subtotalPaise! + c.gstPaise!, `seats=${seats}`).toBe(c.totalPaise!);
    }
  });

  it("never produces a fractional paise", () => {
    for (const seats of [1, 3, 7, 13, 29, 57]) {
      for (const base of [1, 99, 100, 333, 499900, 1234567]) {
        const c = monthlyCharge(plan({ basePricePaise: base, pricePerSeatPaise: 33 }), seats);
        for (const v of [c.seatsPaise, c.subtotalPaise, c.gstPaise, c.totalPaise]) {
          expect(Number.isInteger(v), `${base}/${seats} → ${v}`).toBe(true);
        }
      }
    }
  });

  it("applies the stated GST rate, so the constant and the maths cannot drift", () => {
    const c = monthlyCharge(plan({ basePricePaise: 100000, pricePerSeatPaise: 0 }), 1);
    expect(c.gstPaise).toBe(Math.round((100000 * GST_PCT) / 100));
  });
});

describe("unpriced is not free", () => {
  it("a tier with no base price is unpriced, not zero", () => {
    const c = monthlyCharge(plan({ basePricePaise: null }), 5);
    expect(c.unpriced).toBe(true);
    expect(c.totalPaise).toBeNull();           // NOT 0
  });

  it("a genuinely free tier is priced at zero and totals zero", () => {
    // The distinction the null exists for. Free is a decision; unset is not.
    const c = monthlyCharge(plan({ basePricePaise: 0, pricePerSeatPaise: 0 }), 5);
    expect(c.unpriced).toBe(false);
    expect(c.totalPaise).toBe(0);
  });

  it("is unpriced when excess seats exist but no seat rate does", () => {
    const c = monthlyCharge(plan({ pricePerSeatPaise: null }), 13);
    expect(c.unpriced).toBe(true);
    expect(c.excessSeats).toBe(3);             // still reported, so the board can explain why
  });

  it("is NOT unpriced when there is no seat rate but also no excess seats", () => {
    // A tier nobody has outgrown is fully priced without a seat rate.
    const c = monthlyCharge(plan({ pricePerSeatPaise: null }), 4);
    expect(c.unpriced).toBe(false);
    expect(c.totalPaise).toBe(589882);
  });

  it("a tenant with no plan at all is unpriced, contributing nothing", () => {
    const c = monthlyCharge(null, 20);
    expect(c.unpriced).toBe(true);
    expect(c.totalPaise).toBeNull();
    expect(c.basePaise).toBeNull();
  });
});

describe("rupees", () => {
  it("renders paise as rupees with Indian grouping", () => {
    expect(rupees(499900)).toBe("₹4,999");
    expect(rupees(100000000)).toBe("₹10,00,000");   // ten lakh, not 1,000,000
    expect(rupees(0)).toBe("₹0");
  });

  it("shows paise only when there are any", () => {
    expect(rupees(499950)).toBe("₹4,999.50");
    expect(rupees(1)).toBe("₹0.01");
  });

  it("renders unpriced as a dash, never as zero rupees", () => {
    expect(rupees(null)).toBe("—");
  });
});

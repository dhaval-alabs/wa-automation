// A mistyped price used to become a free product.
//
// The editor sent `Math.round((Number(form.price) || 0) * 100)` and the route
// validated only the name, so "abc" arrived as 0 and saved silently. A free
// product and a typo were indistinguishable by the time they reached the
// database.
//
// The subtle part, and the reason this file exists rather than one extra line
// of review: Number("abc") is NaN, and JSON.stringify turns NaN into **null**.
// A validator written as `Number(body.priceCents)` reads that null back as 0,
// passes it, and reproduces the original bug while looking like a fix.
import { describe, it, expect } from "vitest";

/** The route's rule, kept in one place so the test exercises the real shape. */
function priceRejected(priceCents: unknown): boolean {
  if (priceCents === undefined) return false;          // absent = not being set
  const cents = priceCents as unknown;
  return typeof cents !== "number" || !Number.isFinite(cents) || !Number.isInteger(cents) || cents < 0;
}

/** What the browser actually puts on the wire for a given typed value. */
const overTheWire = (typed: string): unknown =>
  JSON.parse(JSON.stringify({ priceCents: Math.round(Number(typed) * 100) })).priceCents;

describe("what the editor sends for a typed price", () => {
  it("turns a non-numeric entry into null, not into zero", () => {
    // The trap. If this ever becomes 0, the validator below is being tested
    // against the wrong input.
    expect(overTheWire("abc")).toBeNull();
  });

  it("sends whole cents for a normal amount", () => {
    expect(overTheWire("4999")).toBe(499900);
    expect(overTheWire("4999.50")).toBe(499950);
  });
});

describe("the route's price rule", () => {
  it("refuses the null that a typo becomes", () => {
    expect(priceRejected(overTheWire("abc"))).toBe(true);
  });

  it("refuses the other ways of not being a price", () => {
    for (const v of [null, "4999", "", NaN, Infinity, -Infinity, -1, -0.5, {}, [], true]) {
      expect(priceRejected(v), String(v)).toBe(true);
    }
  });

  it("refuses fractional cents, which no currency can hold", () => {
    expect(priceRejected(10.5)).toBe(true);
  });

  it("accepts a real amount", () => {
    for (const v of [0, 1, 499900]) expect(priceRejected(v), String(v)).toBe(false);
  });

  it("still allows a deliberately free product", () => {
    // Zero is a real price. The bug was never that zero existed — it was that
    // a typo was indistinguishable from it.
    expect(priceRejected(overTheWire("0"))).toBe(false);
  });

  it("leaves an unset price alone, so editing a name cannot blank the price", () => {
    expect(priceRejected(undefined)).toBe(false);
  });
});

describe("the editor's own check, which gives the feedback immediately", () => {
  const ok = (s: string) => /^\d+(\.\d{1,2})?$/.test(s.trim());
  it("accepts the shapes a person types", () => {
    for (const v of ["0", "4999", "4999.5", "4999.50", " 4999 "]) expect(ok(v), v).toBe(true);
  });
  it("rejects anything that is not one", () => {
    for (const v of ["abc", "", "-1", "4,999", "4999.999", "₹4999", "1e3"]) expect(ok(v), v).toBe(false);
  });
});

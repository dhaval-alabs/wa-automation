// Building an LSQ attribute payload.
//
// The stakes are asymmetric. Omitting an attribute loses grading for one lead;
// writing a JUNK value makes an ungraded lead look graded, and every consumer
// downstream then has to special-case it — LSQ itself returns the literal "-"
// when reading an unset custom field, which is where that habit comes from.
import { describe, it, expect } from "vitest";
import { lsqAttributes } from "../leadsquared";

describe("lsqAttributes", () => {
  it("keeps real values", () => {
    expect(lsqAttributes([["mx_gclid", "Cj0KCQ_abc123"], ["mx_sclx_id", "sclx_01J8Z3"]])).toEqual([
      { Attribute: "mx_gclid", Value: "Cj0KCQ_abc123" },
      { Attribute: "mx_sclx_id", Value: "sclx_01J8Z3" },
    ]);
  });

  it("omits an attribute rather than writing LSQ's own unset placeholder", () => {
    // "-" is what LSQ hands back for a field that was never set. Writing it
    // would be indistinguishable from a real answer.
    for (const junk of ["-", "null", "NULL", "n/a", "N/A", "na", "nil", "undefined", "none", "", "   "]) {
      expect(lsqAttributes([["mx_gclid", junk]])).toEqual([]);
    }
  });

  it("omits null and undefined without being asked to check first", () => {
    expect(lsqAttributes([["mx_gclid", null], ["mx_sclx_id", undefined]])).toEqual([]);
  });

  it("drops only the empty one, keeping its neighbour", () => {
    // The failure that matters: one bad value must not take a good one with it.
    expect(lsqAttributes([["mx_gclid", ""], ["mx_sclx_id", "sclx_ok"]]))
      .toEqual([{ Attribute: "mx_sclx_id", Value: "sclx_ok" }]);
  });

  it("trims, because a space-padded value is a real value", () => {
    expect(lsqAttributes([["mx_gclid", "  Cj0KCQ  "]])).toEqual([{ Attribute: "mx_gclid", Value: "Cj0KCQ" }]);
  });

  it("truncates to the field's MaxLength — LSQ rejects the WHOLE payload on overflow", () => {
    const long = "g".repeat(400);
    const [attr] = lsqAttributes([["mx_gclid", long]]);
    expect(attr.Value).toHaveLength(256);
  });

  it("does not mistake a legitimate value that merely contains a junk word", () => {
    // "none" is junk; "nonexistent-campaign" is a GCLID-shaped string.
    expect(lsqAttributes([["mx_gclid", "nonexistent-campaign"]]))
      .toEqual([{ Attribute: "mx_gclid", Value: "nonexistent-campaign" }]);
  });

  it("returns an empty list for an empty input, so callers can spread it safely", () => {
    expect(lsqAttributes([])).toEqual([]);
  });
});

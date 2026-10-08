// Measuring whether the campaign code survives the trip.
//
// Half of all tracked clicks reach us without their code — 74 of 151 between
// 20 September and 7 October 2026. That number is useless as it stands,
// because it mixes people who clicked and never wrote a message with codes a
// WhatsApp client stripped on the way. Only the second is ours to fix.
//
// The shape function tells them apart. A missing MARKER with the payload still
// present is a different bug from nothing arriving at all, and a short payload
// is a third thing again — truncation rather than removal.
//
// The hard rule for this study: counts only. Nothing recorded here may permit
// any part of a customer's message to be reconstructed, which is why these
// tests assert on what the probe does NOT carry as well as what it does.
import { describe, it, expect } from "vitest";
import { invisibleRefShape } from "@/lib/handlehub";

const ZW0 = "​", ZW1 = "‌", MARK = "‍‍‍";
const payload = (n: number) => Array.from({ length: n }, (_, i) => (i % 2 ? ZW1 : ZW0)).join("");

describe("the shape of the invisible reference", () => {
  it("sees a marker and counts what follows it", () => {
    const s = invisibleRefShape(`Hi there${MARK}${payload(24)}`);
    expect(s).toEqual({ mark: true, bits: 24, stray: 0 });
  });

  it("reports a clean miss when nothing zero-width arrived", () => {
    expect(invisibleRefShape("Hi! I'd like to know about the courses.")).toEqual({ mark: false, bits: 0, stray: 0 });
  });

  it("distinguishes a STRIPPED MARKER from nothing arriving", () => {
    // The whole point. A client that drops U+200D but keeps U+200B/C leaves
    // the payload behind, and that reads as "no code" today — a different
    // fault from the message never carrying one, and a fixable one.
    const s = invisibleRefShape(`Hi there${payload(24)}`);
    expect(s.mark).toBe(false);
    expect(s.stray).toBe(24);
  });

  it("shows truncation as a short payload rather than as a miss", () => {
    const s = invisibleRefShape(`Hi${MARK}${payload(6)}`);
    expect(s).toEqual({ mark: true, bits: 6, stray: 0 });
  });

  it("stops counting at the first visible character after the payload", () => {
    // Trailing prose must not inflate the count, or every message looks
    // truncated differently depending on how much the person wrote.
    expect(invisibleRefShape(`${MARK}${payload(8)} and then some words`).bits).toBe(8);
  });

  it("counts nothing for an empty message", () => {
    expect(invisibleRefShape("")).toEqual({ mark: false, bits: 0, stray: 0 });
  });

  it("carries no part of the message", () => {
    // Asserted, not assumed: the probe is a shape, and the study depends on
    // this staying true for a week of real customer messages.
    const secret = "my number is 9876543210 and my email is a@b.com";
    const s = invisibleRefShape(`${secret}${MARK}${payload(12)}`);
    expect(JSON.stringify(s)).not.toContain("9876543210");
    expect(JSON.stringify(s)).not.toContain("@");
    expect(Object.keys(s).sort()).toEqual(["bits", "mark", "stray"]);
    expect(Object.values(s).every(v => typeof v === "number" || typeof v === "boolean")).toBe(true);
  });
});

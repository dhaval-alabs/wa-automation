// LeadSquared allows 20 calls per 5 seconds per account. The broadcast-note
// drain, the chat-note flush and live chats all called it as fast as they could,
// side by side, and kept tripping the limit during a broadcast (10 Dec 2026).
// Every call now takes a turn from one pacer, spaced to stay under the limit.
import { describe, it, expect, beforeEach } from "vitest";
import { readFileSync } from "node:fs";
import { lsqSlot } from "../leadsquared";

describe("one LeadSquared call at a time, spaced", () => {
  beforeEach(() => { process.env.LSQ_MIN_CALL_GAP_MS = "340"; });
  it("hands out turns 340 ms apart, so 5 seconds hold at most 15", () => {
    const t = 1e13;                                   // far past any earlier turn
    expect([lsqSlot(t), lsqSlot(t), lsqSlot(t), lsqSlot(t + 100)]).toEqual([0, 340, 680, 920]);
    expect(Math.floor(5000 / 340) + 1).toBeLessThan(20);
  });
  it("an idle pacer lets the next call go at once", () => {
    expect(lsqSlot(2e13)).toBe(0);
  });
  it("every LeadSquared call goes through it", () => {
    const src = readFileSync(`${process.cwd()}/src/lib/leadsquared.ts`, "utf8");
    expect(src.match(/extFetch\(/g)).toHaveLength(1);   // the one inside lsqFetch
    expect((src.match(/lsqFetch\(/g) ?? []).length).toBeGreaterThanOrEqual(16);
  });
});

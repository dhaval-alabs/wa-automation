import { describe, it, expect } from "vitest";
import { judge, lastCompleteBucket, describeGap, DEFAULT_MIN_GAP, DEFAULT_MIN_RATIO, type Bucket } from "../sendgap";

// Calibrated against wa_broadcaster's own two numbers, 10 Aug - 15 Sep 2026:
//
//   +91 95555 25908  ratio 1.0 EVERY day, gap between -2 and +1
//   +91 95552 19007  ratio 1.2-4.3, gap up to 88 (not every send starts here)
//   14 Sep incident  ratio 16.0, gap 5,109
//
// The thresholds have to sit above the second line and below the third. These
// tests pin real days from that measurement so a later "let's make it more
// sensitive" cannot quietly start paging someone every morning.

const j = (meta: number, ours: number) => judge(meta, ours, DEFAULT_MIN_GAP, DEFAULT_MIN_RATIO);

describe("threshold calibration", () => {
  it("does not fire on the real incident-free days of the noisier number", () => {
    // [Meta sent, accounted] — every Organic day from the measurement.
    const quiet: [number, number][] = [
      [77, 46], [76, 52], [742, 1074], [716, 962], [696, 1091], [277, 474],
      [51, 40], [103, 87], [142, 112], [117, 96], [136, 112], [152, 125],
      [92, 71], [62, 36], [97, 72], [60, 27], [125, 56], [80, 33], [55, 20],
      [64, 28], [93, 50], [125, 73], [164, 95], [63, 44], [50, 35], [83, 49],
      [100, 51], [101, 33], [112, 79], [125, 81], [103, 40], [122, 34],
      [115, 27], [137, 63], [135, 54],
    ];
    for (const [meta, ours] of quiet) {
      expect(j(meta, ours).alert, `Meta ${meta} vs ${ours} should be quiet`).toBe(false);
    }
  });

  it("does not fire on the number that tracks Meta exactly", () => {
    for (const [meta, ours] of [[102, 104], [55, 55], [99, 100], [4, 4], [24, 24]] as [number, number][]) {
      expect(j(meta, ours).alert).toBe(false);
    }
  });

  it("FIRES on the real 14 Sep numbers", () => {
    const v = j(5449, 340);
    expect(v.alert).toBe(true);
    expect(v.gap).toBe(5109);
    expect(v.ratio).toBeCloseTo(16.0, 1);
  });

  it("catches an attack an order of magnitude smaller than the real one", () => {
    expect(j(500, 60).alert).toBe(true);      // gap 440, ratio 8.3
    expect(j(300, 50).alert).toBe(true);      // gap 250, ratio 6.0
  });

  it("needs BOTH a large gap and a large ratio — either alone is normal traffic", () => {
    expect(j(5000, 4700).alert).toBe(false);  // big gap, ratio 1.06 — a real broadcast
    expect(j(60, 5).alert).toBe(false);       // ratio 12, but only 55 messages
  });

  it("treats sends we cannot account for at all as infinite ratio, still gated on volume", () => {
    expect(j(1000, 0).ratio).toBe(Infinity);
    expect(j(1000, 0).alert).toBe(true);
    expect(j(10, 0).alert).toBe(false);       // a handful, unexplained — not an incident
  });

  it("never alerts when Meta counted fewer than we logged", () => {
    expect(j(50, 500).alert).toBe(false);
    expect(j(0, 274).alert).toBe(false);      // the day the number was restricted
  });
});

describe("day selection", () => {
  const now = Date.UTC(2026, 8, 15, 12, 0, 0);
  const day = (d: number, sent: number): Bucket => ({
    start: Date.UTC(2026, 8, d, 0, 0, 0) / 1000,
    end: Date.UTC(2026, 8, d + 1, 0, 0, 0) / 1000,
    sent,
  });

  it("judges the most recent FINISHED day, never the partial one", () => {
    const b = lastCompleteBucket([day(12, 1), day(13, 2), day(14, 3), day(15, 4)], now);
    expect(b?.sent).toBe(3);
  });

  it("returns nothing when no day has finished, rather than judging a partial one", () => {
    expect(lastCompleteBucket([day(15, 4)], now)).toBeNull();
    expect(lastCompleteBucket([], now)).toBeNull();
  });

  it("is not fooled by buckets arriving out of order", () => {
    expect(lastCompleteBucket([day(14, 3), day(12, 1), day(13, 2)], now)?.sent).toBe(3);
  });
});

describe("wording", () => {
  it("says plainly that something else is sending", () => {
    const d = describeGap({ skipped: false, day: "2026-09-14", metaSent: 5449, accounted: 340, gap: 5109, ratio: 16, alert: true });
    expect(d).toContain("5109 SENDS THIS PORTAL DID NOT MAKE");
    expect(d).toContain("Something else is sending as this number");
  });

  it("renders an infinite ratio without printing NaN or Infinity", () => {
    const d = describeGap({ skipped: false, day: "2026-09-14", metaSent: 900, accounted: 0, gap: 900, ratio: Infinity, alert: true });
    expect(d).toContain("∞");
    expect(d).not.toContain("Infinity");
  });
});

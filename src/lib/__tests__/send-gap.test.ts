import { describe, it, expect, vi, beforeEach } from "vitest";
import { judge, lastCompleteBucket, describeGap, compareSends, DEFAULT_MIN_GAP, DEFAULT_MIN_RATIO, type Bucket } from "../sendgap";

// Used only by the "Meta returns no data points" suite below — declared here
// because vi.mock/vi.hoisted must sit at module top level.
const gapH = vi.hoisted(() => ({ replies: 0 }));
vi.mock("../supabase", () => ({
  db: () => ({
    from(table: string) {
      const b: Record<string, unknown> = {};
      b.select = () => b; b.eq = () => b; b.in = () => b; b.gte = () => b;
      b.lt = () => Promise.resolve(table === "wa_conv_messages" ? { count: gapH.replies, error: null } : { data: [{ id: "c1" }], error: null });
      return b;
    },
  }),
}));
vi.mock("../store", () => ({ getSetting: async (_k: string, d: unknown) => d }));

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
    const d = describeGap({ skipped: false, day: "2026-09-14", metaSent: 5449, accounted: 340, gap: 5109, ratio: 16, alert: true, metaDataMissing: false });
    expect(d).toContain("5109 SENDS THIS PORTAL DID NOT MAKE");
    expect(d).toContain("Something else is sending as this number");
  });

  it("renders an infinite ratio without printing NaN or Infinity", () => {
    const d = describeGap({ skipped: false, day: "2026-09-14", metaSent: 900, accounted: 0, gap: 900, ratio: Infinity, alert: true, metaDataMissing: false });
    expect(d).toContain("∞");
    expect(d).not.toContain("Infinity");
  });
});

// 16 Sep 2026: three low-volume numbers (Pooja Singh, Divesh, Pooja rawat) sat
// permanently on "no complete day to compare yet" in the health card. Checked
// live: Meta's analytics returns NO data_points key at all for these WABAs —
// not an empty array of zero-sent days, nothing — once real volume is near
// zero. Waiting for "the next complete day" never resolves on a number like
// that. Pinned to what was actually found for each of the three:
//   Pooja Singh   0 Meta data points, 0 accounted  -> confirmed quiet
//   Divesh        0 Meta data points, 95 accounted -> Meta hasn't reported a
//                 day we know we sent on; a reporting-lag question, not a
//                 hijack signal (that direction never alerts — see judge()).
//   Pooja rawat   0 Meta data points, 0 accounted  -> confirmed quiet
describe("Meta returns no data points at all (16 Sep low-volume numbers)", () => {
  beforeEach(() => { gapH.replies = 0; });

  it("Pooja Singh — confirmed quiet, not a perpetual watch", async () => {
    const v = await compareSends("ch1", []); // Meta: no data_points at all
    expect(v.skipped).toBe(false);
    expect(v.metaDataMissing).toBe(true);
    expect(v.accounted).toBe(0);
    expect(v.alert).toBe(false);
    expect(describeGap(v)).toContain("no messages sent on either side");
  });

  it("Divesh — we sent 95, Meta shows nothing: flagged as a lag question, never as an alert", async () => {
    gapH.replies = 95;
    const v = await compareSends("ch2", []);
    expect(v.metaDataMissing).toBe(true);
    expect(v.accounted).toBe(95);
    expect(v.alert).toBe(false); // Meta under-reporting is never hijack evidence
    const d = describeGap(v);
    expect(d).toContain("we show 95 sent");
    expect(d).toContain("reporting lag");
    expect(d).not.toContain("SENDS THIS PORTAL DID NOT MAKE");
  });

  it("distinguishes the two cases so a caller can tell confirmed-quiet from worth-a-glance", async () => {
    const quiet = await compareSends("ch1", []);
    gapH.replies = 95;
    const lag = await compareSends("ch2", []);
    // Same shape, different meaning — a caller must branch on accounted, not
    // just on metaDataMissing, to tell them apart.
    expect(quiet.metaDataMissing).toBe(lag.metaDataMissing);
    expect(quiet.accounted).not.toBe(lag.accounted);
  });

  it("still uses the normal path when Meta DOES return a bucket, even a quiet one", async () => {
    const bucket: Bucket = { start: 1789200000, end: 1789286400, sent: 0 };
    const v = await compareSends("ch1", [bucket], 1789300000_000);
    expect(v.metaDataMissing).toBe(false);
    expect(v.day).toBe(new Date(bucket.start * 1000).toISOString().slice(0, 10));
  });
});

// A series folds a recurring sender's broadcasts into ONE History entry.
//
// The fee-reminder sheet sends a small broadcast on every sync; each was its
// own History row. Runs now carry series "fee-reminders" and History shows one
// row summed over them. Each run stays its own campaign, so the queue's
// one-phone-per-campaign guard never drops a student's next reminder.
import { describe, it, expect, vi, beforeEach } from "vitest";
import { summariseSeries, seriesDisplayName, isSeriesKey, historyPage, pageParam, type HistoryRow } from "../series";

const h = vi.hoisted(() => ({ created: [] as Record<string, unknown>[] }));

vi.mock("../store", () => ({
  createCampaign: async (c: Record<string, unknown>) => { h.created.push(c); return { id: `c${h.created.length}`, ...c }; },
  getCampaign: async () => null,
  recipientsForAudience: async () => [],
}));
vi.mock("../whatsapp", () => ({ checkTemplateSendable: async () => ({ ok: true }) }));
vi.mock("../channels", () => ({ credsFor: async () => null, explicitDefaultChannel: async () => null }));
vi.mock("../campaign", () => ({
  startSend: async (_c: unknown, recipients: unknown[]) =>
    ({ enqueued: recipients.length, sentNow: recipients.length, queuedRemaining: 0, status: "sent", failed: 0, skipped: 0, message: "ok" }),
}));

const { runBroadcast, BroadcastError } = await import("../broadcast");

beforeEach(() => { h.created = []; });

const run = (over: Partial<HistoryRow>): HistoryRow => ({
  id: "x", name: "Fee reminders · 27 Oct 2026, 12:48 PM", templateName: "fee_installment_reminder", status: "sent",
  totalRecipients: 1, sentCount: 1, failedCount: 0, createdAt: "2026-10-27T07:18:00.000Z", series: "fee-reminders",
  ...over,
});

describe("summariseSeries", () => {
  it("folds every run of a series into one row, summed and dated by the latest run", () => {
    const rows = summariseSeries([
      run({ id: "a", totalRecipients: 27, sentCount: 27, createdAt: "2026-10-27T07:18:00.000Z" }),
      run({ id: "b", totalRecipients: 2, sentCount: 1, failedCount: 1, createdAt: "2026-10-28T04:50:00.000Z", name: "Fee reminders · 28 Oct 2026, 10:20 AM" }),
      run({ id: "c", totalRecipients: 1, sentCount: 1, createdAt: "2026-10-27T11:05:00.000Z" }),
    ]);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      id: "series:fee-reminders", series: "fee-reminders", name: "Fee reminders", runs: 3,
      totalRecipients: 30, sentCount: 29, failedCount: 1, createdAt: "2026-10-28T04:50:00.000Z",
    });
  });

  it("keeps different series apart and skips ordinary broadcasts", () => {
    const rows = summariseSeries([run({ id: "a" }), run({ id: "b", series: "exam-alerts", name: "Exam alerts · 1 Nov" }), run({ id: "c", series: null })]);
    expect(rows.map(r => [r.series, r.runs])).toEqual([["fee-reminders", 1], ["exam-alerts", 1]]);
  });

  it("is still sending while any run is, otherwise ends as the latest run did", () => {
    expect(summariseSeries([run({ id: "a", status: "sending", createdAt: "2026-10-27T00:00:00Z" }), run({ id: "b", createdAt: "2026-10-28T00:00:00Z" })])[0].status).toBe("sending");
    expect(summariseSeries([run({ id: "a", status: "sent", createdAt: "2026-10-27T00:00:00Z" }), run({ id: "b", status: "failed", createdAt: "2026-10-28T00:00:00Z" })])[0].status).toBe("failed");
  });

  it("sums live delivery numbers only when every run has them", () => {
    const live = { attempted: 2, accepted: 2, delivered: 2, read: 1, failed: 0, skipped: 0 };
    const all = summariseSeries([run({ id: "a", ...live }), run({ id: "b", ...live })])[0];
    expect(all).toMatchObject({ attempted: 4, delivered: 4, read: 2 });
    const partial = summariseSeries([run({ id: "a", ...live }), run({ id: "b" })])[0];
    expect(partial.attempted).toBeUndefined();
    expect(partial.delivered).toBeUndefined();
  });
});

describe("historyPage", () => {
  // Every page, fetched the way the History route fetches it (ordinary
  // broadcasts from max(0, offset - series) only), must add up to the whole
  // history in date order, newest first, with nothing repeated or lost.
  function pages(plainAt: number[], seriesAt: number[], limit: number) {
    const plain = plainAt.map(t => `p${t}`);
    const series = seriesAt.map(t => ({ item: `s${t}`, plainNewer: plainAt.filter(p => p > t).length }));
    const out: string[][] = [];
    for (let offset = 0; offset < plain.length + series.length; offset += limit) {
      const start = Math.max(0, offset - series.length);
      out.push(historyPage(plain.slice(start, offset + limit), start, series, offset, limit)
        .map(s => ("plain" in s ? s.plain : s.series)));
    }
    return out;
  }

  it("places a series among ordinary broadcasts by the date of its latest run", () => {
    expect(pages([90, 80, 60, 50], [70], 2)).toEqual([["p90", "p80"], ["s70", "p60"], ["p50"]]);
  });

  it("adds up to the whole history on every page size, wherever the series fall", () => {
    const plainAt = [100, 95, 90, 72, 60, 41, 40, 30, 12, 5];
    const seriesAt = [99, 73, 35, 1];
    const whole = [...plainAt.map(t => ({ t, id: `p${t}` })), ...seriesAt.map(t => ({ t, id: `s${t}` }))]
      .sort((a, b) => b.t - a.t).map(x => x.id);
    for (const limit of [1, 2, 3, 5, 20]) expect(pages(plainAt, seriesAt, limit).flat()).toEqual(whole);
  });

  it("works with no series and with nothing but series", () => {
    expect(pages([3, 2, 1], [], 2)).toEqual([["p3", "p2"], ["p1"]]);
    expect(pages([], [9, 4], 1)).toEqual([["s9"], ["s4"]]);
  });

  it("reads ?page= as a whole number from 1", () => {
    expect([pageParam("2"), pageParam("2.7"), pageParam(null), pageParam("0"), pageParam("-3"), pageParam("abc")]).toEqual([2, 2, 1, 1, 1, 1]);
  });
});

describe("series names and keys", () => {
  it("names a series after its runs, without their timestamp", () => {
    expect(seriesDisplayName("Fee reminders · 28 Oct 2026, 10:20 AM", "fee-reminders")).toBe("Fee reminders");
    expect(seriesDisplayName(null, "fee-reminders")).toBe("Fee reminders");
  });

  it("accepts short lowercase slugs only", () => {
    for (const ok of ["fee-reminders", "a", "exam2026"]) expect(isSeriesKey(ok)).toBe(true);
    for (const bad of ["", "Fee", "-fee", "fee reminders", "fee_reminders", "x".repeat(61), 5, null]) expect(isSeriesKey(bad)).toBe(false);
  });
});

describe("runBroadcast with a series", () => {
  const base = { mode: "recipients" as const, templateName: "fee_installment_reminder", languageCode: "en", name: "Fee reminders · 28 Oct 2026, 10:20 AM", recipients: [{ phone: "919876500001", name: "Asha Verma" }] };

  it("stores the series on the campaign it creates", async () => {
    await runBroadcast({ ...base, series: "fee-reminders" });
    expect(h.created[0]).toMatchObject({ series: "fee-reminders" });
  });

  it("leaves an ordinary broadcast out of any series", async () => {
    await runBroadcast(base);
    expect(h.created[0].series ?? null).toBeNull();
  });

  it("refuses a malformed series before creating anything", async () => {
    await expect(runBroadcast({ ...base, series: "Fee Reminders" })).rejects.toBeInstanceOf(BroadcastError);
    expect(h.created).toEqual([]);
  });
});

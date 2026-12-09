// History's row for a broadcast that was sent again (9 Dec 2026). "Christmas
// offer" read "1,075 people" and Sent 263%, Delivered 261%, Read 128%, Failed 0%.
// The row assumed everyone sent again had FAILED the first time, and took them
// off "people" and off "failed". "Send again" also reaches people who were held
// back (no opt-in, then opted in), never delivered, or never read, so here it
// took 2,727 people off a base of 1,075 that never held them. The row now counts
// PEOPLE, once each, by their best result, the way the broadcast's own page does.
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { summariseSeries, type HistoryRow, type PersonCounts } from "../series";
import { collapseRecipients, personCounts, type LogRow } from "../campaignrecipients";

const read = (p: string) => readFileSync(`${process.cwd()}/${p}`, "utf8");
const KEY = "retry-d96bdd0c76d6";

// The real numbers on 9 Dec: 4,942 people; 3,865 held back for no opt-in, then
// opted in by the CSV upload and sent again; 1,138 of those still in the queue.
const original: HistoryRow = {
  id: "d96bdd0c", name: null, templateName: "christmas_offer", status: "partial",
  totalRecipients: 4942, sentCount: 820, failedCount: 255, createdAt: "2026-12-09T07:52:00Z", series: KEY,
  attempted: 1075, accepted: 820, delivered: 810, read: 394, failed: 255, skipped: 3867,
};
const retry: HistoryRow = {
  id: "c6a75124", name: "christmas_offer · retry", templateName: "christmas_offer", status: "sending",
  totalRecipients: 3865, sentCount: 2003, failedCount: 724, createdAt: "2026-12-09T08:44:00Z", series: KEY,
  attempted: 2727, accepted: 2003, delivered: 1991, read: 979, failed: 724, skipped: 0,
};
// Per person, best result: 1,140 still held back (1,138 waiting + 2 opted out).
const people: PersonCounts = { attempted: 3802, accepted: 2823, delivered: 2801, read: 1373, failed: 979, skipped: 1140 };

const pct = (n: number, d: number) => (d ? Math.round((n / d) * 100) : 0);

describe("a sent-again broadcast counts people, once each", () => {
  const [row] = summariseSeries([retry, original], new Map([[KEY, people]]));
  it("uses the per-person counts", () => {
    expect([row.attempted, row.accepted, row.delivered, row.read, row.failed, row.skipped]).toEqual([3802, 2823, 2801, 1373, 979, 1140]);
  });
  it("no rate is over 100%, and sent + failed = people tried", () => {
    expect([pct(row.accepted!, row.attempted!), pct(row.delivered!, row.attempted!), pct(row.read!, row.attempted!), pct(row.failed!, row.attempted!)]).toEqual([74, 74, 36, 26]);
    expect(row.accepted! + row.failed!).toBe(row.attempted);
  });
  it("still reads as the original, with how many were sent again", () => {
    expect([row.totalRecipients, row.retried, row.createdAt]).toEqual([4942, 3865, original.createdAt]);
  });
});

describe("without per-person counts, it never shows over 100%", () => {
  const [row] = summariseSeries([retry, original]);
  it("adds up messages: every rate's top number is part of its bottom number", () => {
    expect([row.attempted, row.accepted, row.failed]).toEqual([3802, 2823, 979]);
    for (const n of [row.accepted!, row.delivered!, row.read!, row.failed!]) expect(n).toBeLessThanOrEqual(row.attempted!);
  });
  it("never takes the people sent again off failed (they may not have failed)", () => {
    expect(row.failedCount).toBe(979);
  });
});

describe("personCounts: each person once, by their best result", () => {
  const log = (campaign_id: string, phone: string, status: string, error_detail: string | null = null): LogRow =>
    ({ campaign_id, phone, recipient_name: null, status, error_detail, sent_at: "2026-12-09T08:00:00Z", delivered_at: null, read_at: null });
  const rows = [
    log("orig", "919800000001", "skipped", "no opt-in on record"), log("retry", "919800000001", "read"),     // held back, then read
    log("orig", "919800000002", "skipped", "no opt-in on record"),                                         // still waiting
    log("orig", "919800000003", "failed", "Message undeliverable"), log("retry", "919800000003", "delivered"),
    log("orig", "919800000004", "sent"), log("retry", "919800000004", "failed"),                            // best stays sent
  ];
  it("counts", () => {
    expect(personCounts(collapseRecipients(rows))).toEqual({ attempted: 3, accepted: 3, delivered: 2, read: 1, failed: 0, skipped: 1 });
  });
});

describe("wiring", () => {
  it("History works out per-person counts for the sent-again entries on the page", () => {
    const route = read("src/app/api/admin/campaigns/route.ts");
    expect(route).toContain("personCountsFor(");
    expect(route).toContain(", people)[0]");
  });
});

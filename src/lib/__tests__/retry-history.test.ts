// "Retry failed" updates the SAME History entry (30 Nov): the original keeps its
// name, its place and its recipient count; people a retry fixed stop counting
// as failed; a paced original can still be stopped; and opening the original
// shows its retries. A retry is still its own run underneath (series.ts says why).
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { summariseSeries, isRetrySeriesKey, type HistoryRow, type PersonCounts } from "../series";

const read = (p: string) => readFileSync(`${process.cwd()}/${p}`, "utf8");
const KEY = "retry-a8b764942364";

// The real shape on 30 Nov: a paced broadcast, 51 failed, 47 retried (46 sent, 1 failed).
const original: HistoryRow = {
  id: "a8b76494", name: "Past registrants · W014 invite (2,000/day)", templateName: "mc_next_session_invite", status: "sending",
  totalRecipients: 7132, sentCount: 6234, failedCount: 51, createdAt: "2026-11-27T14:10:00Z", series: KEY,
  attempted: 6285, accepted: 6234, delivered: 6000, read: 3000, failed: 51, skipped: 0, note: "Today's 2,000 sent — resumes at 10:00 tomorrow.",
};
const retry: HistoryRow = {
  id: "15bfc4ab", name: "Past registrants · W014 invite (2,000/day) · retry", templateName: "mc_next_session_invite", status: "sent",
  totalRecipients: 47, sentCount: 46, failedCount: 1, createdAt: "2026-11-30T05:33:00Z", series: KEY,
  attempted: 47, accepted: 46, delivered: 40, read: 20, failed: 1, skipped: 0,
};

// Per person, by best result (9 Dec: History counts people, as the page does): the 46 the retry reached are sent, 5 still failed.
const people: PersonCounts = { attempted: 6285, accepted: 6280, delivered: 6040, read: 3020, failed: 5, skipped: 0 };

describe("a retried broadcast stays one History entry, as it was", () => {
  const [row] = summariseSeries([retry, original], new Map([[KEY, people]]));
  it("keeps the original's name, place (date) and recipients", () => {
    expect(isRetrySeriesKey(KEY)).toBe(true);
    expect(isRetrySeriesKey("fee-reminders")).toBe(false);
    expect([row.name, row.createdAt, row.totalRecipients, row.id]).toEqual([original.name, original.createdAt, 7132, `series:${KEY}`]);
  });
  it("people a retry fixed no longer count as failed", () => {
    expect([row.sentCount, row.failedCount]).toEqual([6280, 5]);
    expect([row.attempted, row.accepted, row.delivered, row.read, row.failed]).toEqual([6285, 6280, 6040, 3020, 5]);
  });
  it("says it was retried, and still shows the original's status line", () => {
    expect(row.retried).toBe(47);
    expect(row.status).toBe("sending");
    expect(row.note).toBe(original.note);
  });
  it("recurring senders (fee reminders) are unchanged: summed, dated by the latest run", () => {
    const a: HistoryRow = { ...retry, id: "f1", series: "fee-reminders", name: "Fee reminders · 28 Nov", createdAt: "2026-11-28T07:01:00Z", totalRecipients: 5 };
    const b: HistoryRow = { ...retry, id: "f2", series: "fee-reminders", name: "Fee reminders · 29 Nov", createdAt: "2026-11-29T07:01:00Z", totalRecipients: 4 };
    const [fee] = summariseSeries([a, b]);
    expect([fee.name, fee.createdAt, fee.totalRecipients, fee.retried]).toEqual(["Fee reminders", b.createdAt, 9, undefined]);
  });
});

describe("wiring", () => {
  it("History reads a retried broadcast like the original, with Stop", () => {
    const page = read("src/app/admin/page.tsx");
    expect(page).toContain("const isSeries = c.runs !== undefined && c.retried === undefined;");
    expect(page).toContain("{c.retried.toLocaleString()} that didn&apos;t get it were sent again");
  });
  it("Stop on it stops every run still going out", () => {
    const route = read("src/app/api/admin/campaigns/[id]/stop/route.ts");
    expect(route).toContain("isRetrySeriesKey(key)");
    expect(route).toContain("listSeriesRuns(key)");
  });
  it("opening the original shows its retries too", () => {
    expect(read("src/lib/campaignscope.ts")).toContain("if (campaign.series && isRetrySeriesKey(campaign.series)) return scopeFor(`series:${campaign.series}`);");
  });
});

describe("review: grouped runs are the caller's business only", () => {
  it("listSeriesRuns is scoped like every other company read", () => {
    const store = read("src/lib/store.ts");
    const fn = store.slice(store.indexOf("export async function listSeriesRuns"), store.indexOf("export async function listSeriesRuns") + 700);
    expect(fn).toContain('let q = ownRows(db().from("wa_campaigns").select("*")).eq("auto_send_enabled", false);');
  });
});

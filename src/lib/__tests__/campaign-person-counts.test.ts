// A campaign page counts PEOPLE, once each, by their best result, everywhere on
// the page: the top numbers, "Why N failed", Recipients and Smart retargeting.
// Before (30 Nov), a person who failed and then went through on a retry counted
// as failed at the top (52) while Recipients said 5, and "Retarget failed"
// would have messaged the 46 the retry had already reached.
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { collapseRecipients, failureReasonsOf, segmentRecipients, type LogRow } from "../campaignrecipients";

const read = (p: string) => readFileSync(`${process.cwd()}/${p}`, "utf8");
const log = (campaign_id: string, phone: string, status: string, error_detail: string | null = null, sent_at = "2026-11-28T05:00:00Z"): LogRow =>
  ({ campaign_id, phone, recipient_name: phone.slice(-2), status, error_detail, sent_at, delivered_at: null, read_at: null });

const HELD = "This message was not delivered to maintain healthy ecosystem engagement.";
const rows: LogRow[] = [
  log("orig", "919800000001", "failed", HELD), log("retry", "919800000001", "sent", null, "2026-11-30T05:00:00Z"),   // fixed by the retry
  log("orig", "919800000002", "failed", HELD), log("retry", "919800000002", "failed", HELD, "2026-11-30T05:00:00Z"),  // failed twice
  log("orig", "919800000003", "failed", "Message undeliverable"),                                                    // not retried
  log("orig", "919800000004", "read"),
];

describe("one person, one count", () => {
  const people = collapseRecipients(rows);
  it("failure reasons count failed PEOPLE, by their latest reason", () => {
    expect(failureReasonsOf(people)).toEqual([{ reason: HELD, count: 1 }, { reason: "Message undeliverable", count: 1 }]);
  });
  it("a retarget reaches people whose best result is that segment, minus opt-outs", () => {
    expect(segmentRecipients(people, "failed", new Set()).map(p => p.phone).sort()).toEqual(["919800000002", "919800000003"]);
    expect(segmentRecipients(people, "failed", new Set(["9800000003"])).map(p => p.phone)).toEqual(["919800000002"]);
    expect(segmentRecipients(people, "read", new Set()).map(p => p.phone)).toEqual(["919800000004"]);
  });
});

describe("wiring", () => {
  it("a campaign, or one with its retries, counts a person once; a recurring sender counts once per run", () => {
    const route = read("src/app/api/admin/campaigns/[id]/funnel/route.ts");
    expect(route).toContain("const perPerson = !scope.info.series || scope.retryGroup;");
    expect(route).toContain("campaignFunnel(ids, { acrossRuns: perPerson })");
    expect(route).toContain("(runReasons ?? failureReasonsOf(recipients))");
    expect(route).toContain("perPerson || segment === \"not_delivered\" ? (async () => segmentRecipients(collapseRecipients(await loadLogRows(ids)), segment, await optoutSet(), segment === \"read\" ? await lastInboundByPhone() : undefined))() : retargetRecipients(ids, segment as RetargetSegment)");
    expect(read("src/lib/campaignscope.ts")).toContain("retryGroup: isRetrySeriesKey(key),");
  });
});


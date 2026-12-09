// History → "Send again to the people who…" (7 Dec 2026).
//
// 1. Every "Send again →" went straight to a NEW broadcast, so a resend to the
//    people who never read it became a second History entry. Now a pop-up asks:
//    retry in this campaign (same message, same number, same History entry,
//    their status updates in place) or start a new broadcast with them filled in.
//
// 2. Bug: on arriving at Broadcast from "Send again", the template you wanted
//    was missing until a refresh. Broadcast asked for the template list before
//    the number picker had chosen the primary number, so two lists were in
//    flight (the default account's short list and the primary's), and whichever
//    answered LAST won. Now it waits for the number, and a late answer for a
//    number no longer chosen is thrown away.
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { collapseRecipients, retryPlanFor, segmentRecipients, type LogRow } from "../campaignrecipients";
import { templateListQuery } from "../templatelist";

const read = (p: string) => readFileSync(`${process.cwd()}/${p}`, "utf8");

const row = (o: Partial<LogRow>): LogRow => ({
  campaign_id: "run-1", phone: "919800000001", recipient_name: null, status: "sent",
  error_detail: null, sent_at: "2026-12-01T10:00:00Z", delivered_at: null, read_at: null, ...o,
});

describe("who a retry in this campaign sends to", () => {
  const people = collapseRecipients([
    row({ phone: "919800000001", status: "failed", error_detail: "(#131049) healthy ecosystem" }),
    row({ phone: "919800000002", status: "failed", error_detail: "(#131026) undeliverable" }),
    row({ phone: "919800000003", status: "delivered" }),
    row({ phone: "919800000004", status: "delivered" }),
    row({ phone: "919800000005", status: "sent" }),
    row({ phone: "919800000006", status: "read" }),
  ]);
  it("failed: the same rule as Retry failed (only failures a retry can fix)", () => {
    const p = retryPlanFor(people, "failed", new Set());
    expect(p.send.map(r => r.phone)).toEqual(["919800000001"]);
    expect(p.leftOut).toEqual([{ reason: expect.stringMatching(/isn't on WhatsApp/), count: 1 }]);
  });
  it("got it but didn't read it: everyone whose best result is delivered, minus anyone who opted out since", () => {
    const p = retryPlanFor(people, "delivered_not_read", new Set(["9800000004"]));
    expect(p.send.map(r => r.phone)).toEqual(["919800000003"]);
    expect(p.leftOut).toEqual([{ reason: "Opted out since", count: 1 }]);
  });
  it("never showed as arrived, and read it: their own groups", () => {
    expect(retryPlanFor(people, "sent_not_delivered", new Set()).send.map(r => r.phone)).toEqual(["919800000005"]);
    expect(retryPlanFor(people, "read", new Set()).send.map(r => r.phone)).toEqual(["919800000006"]);
  });
  it("each person keeps the run their best result came from, so the retry sends that run's values", () => {
    expect(retryPlanFor(people, "delivered_not_read", new Set()).send[0].campaignId).toBe("run-1");
  });
  it("read it but didn't reply: anyone who wrote to us after it was sent is left out, as the label promises", () => {
    const readers = collapseRecipients([
      row({ phone: "919800000011", status: "read", sent_at: "2026-12-01T10:00:00Z" }),
      row({ phone: "919800000012", status: "read", sent_at: "2026-12-01T10:00:00Z" }),
      row({ phone: "919800000013", status: "read", sent_at: "2026-12-01T10:00:00Z" }),
    ]);
    const lastInbound = new Map([["9800000011", "2026-12-01T11:00:00Z"], ["9800000012", "2026-11-20T09:00:00Z"]]);
    const p = retryPlanFor(readers, "read", new Set(), lastInbound);
    expect(p.send.map(r => r.phone)).toEqual(["919800000012", "919800000013"]);
    expect(p.leftOut).toEqual([{ reason: "Already replied", count: 1 }]);
    // The "Start a new broadcast" list leaves them out too.
    expect(segmentRecipients(readers, "read", new Set(), lastInbound).map(r => r.phone)).toEqual(["919800000012", "919800000013"]);
  });
  it("a reply only matters for the read group", () => {
    const got = collapseRecipients([row({ phone: "919800000021", status: "delivered", sent_at: "2026-12-01T10:00:00Z" })]);
    expect(retryPlanFor(got, "delivered_not_read", new Set(), new Map([["9800000021", "2026-12-02T10:00:00Z"]])).send).toHaveLength(1);
  });
  it("an unknown group sends to nobody", () => {
    expect(retryPlanFor(people, "everyone", new Set()).send).toEqual([]);
  });
});

describe("which template list Broadcast asks for", () => {
  const primary = { id: "ch-1", kind: "whatsapp" as const, isDefault: true, active: true };
  const other = { id: "ch-2", kind: "whatsapp" as const, isDefault: false, active: true };
  it("waits while the number list is still loading", () => {
    expect(templateListQuery(null, null)).toBeNull();
  });
  it("waits while the picker is about to choose the primary number", () => {
    expect(templateListQuery(null, [primary, other])).toBeNull();
  });
  it("a chosen number: that number's list", () => {
    expect(templateListQuery("ch-2", [primary, other])).toBe("?channelId=ch-2");
    expect(templateListQuery("ch-2", null)).toBe("?channelId=ch-2");
  });
  it("no primary number at all: the default account's list", () => {
    expect(templateListQuery(null, [other])).toBe("");
    expect(templateListQuery(null, [])).toBe("");
  });
  it("an inactive primary, or a non-WhatsApp default, does not count", () => {
    expect(templateListQuery(null, [{ ...primary, active: false }])).toBe("");
    expect(templateListQuery(null, [{ ...primary, kind: "instagram" }])).toBe("");
  });
});

describe("wiring", () => {
  const page = read("src/app/admin/page.tsx");
  const route = read("src/app/api/admin/campaigns/[id]/retry-failed/route.ts");
  it("Send again → opens the choice instead of jumping to Broadcast", () => {
    expect(page).toContain("onClick={() => openSendAgain(detailId, s.segment, s.label)}");
    expect(page).not.toContain("onClick={() => retarget(detailId, s.segment, s.label.toLowerCase())}");
  });
  it("the choice offers both: retry in this campaign, or a new broadcast", () => {
    expect(page).toContain("Retry in this campaign");
    expect(page).toContain("Start a new broadcast");
    expect(page).toContain("retry-failed?segment=${encodeURIComponent(sendAgain.segment)}`, { method: \"POST\" })");
    expect(page).toContain("retarget(sendAgain.campaignId, sendAgain.segment, sendAgain.label.toLowerCase())");
  });
  it("the route retries the asked group, failed when none is given", () => {
    expect(route).toContain('const segment = new URL(req.url).searchParams.get("segment") || "failed";');
    expect(route).toContain("retryPlanFor(all, segment, optedOut, segment === \"read\" ? await lastInboundByPhone() : undefined, { noConsentLast10, waitingLast10: await waitingPhones(scope.ids) })");
    expect(read("src/app/api/admin/campaigns/[id]/funnel/route.ts")).toContain("segment === \"read\" ? await lastInboundByPhone() : undefined");
  });
  it("Broadcast asks for one number's templates at a time and drops late answers", () => {
    expect(page).toContain("const query = templateListQuery(channelId, broadcastChannels);");
    expect(page).toContain("if (query === null) return;");
    expect(page).toMatch(/\.then\(d => \{\s*if \(!live\) return;\s*setTemplates/);
  });
});

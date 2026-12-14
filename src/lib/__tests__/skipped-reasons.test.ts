// 9 Dec 2026: 2,369 people in a broadcast read just "skipped" in History, with
// no reason — they had no marketing opt-in on record. A skipped row now says
// why, in plain words, with what to do.
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { collapseRecipients, explainSkip, type LogRow } from "../campaignrecipients";
import { deliveryMeaning } from "../deliverystatus";

const row = (over: Partial<LogRow>): LogRow => ({
  campaign_id: "c1", phone: "919800000001", recipient_name: "Asha", status: "skipped", error_detail: null,
  sent_at: "2026-12-09T08:18:00Z", delivered_at: null, read_at: null, ...over,
});

describe("why someone was skipped", () => {
  it("no marketing opt-in → says so and points at Record opt-in", () => {
    const e = explainSkip("no opt-in on record");
    expect(e.reason).toMatch(/hasn't agreed to promotional messages/);
    expect(e.fix).toMatch(/Record opt-in/);
  });
  it("opted out → says so, nothing to do", () => {
    expect(explainSkip("opted out").reason).toMatch(/opted out/i);
  });
  it("opt-in check failed → try again", () => {
    expect(explainSkip("opt-in check failed").fix).toMatch(/Send again/);
  });
  it("an unknown or empty reason is still explained, never blank", () => {
    expect(explainSkip(null).reason.length).toBeGreaterThan(5);
    expect(explainSkip("something new").reason).toMatch(/something new/);
  });

  it("a skipped recipient carries its reason through to History", () => {
    const [r] = collapseRecipients([row({ error_detail: "no opt-in on record" })]);
    expect(r.status).toBe("skipped");
    expect(r.reason).toMatch(/promotional/);
    expect(r.fix).toMatch(/Record opt-in/);
    expect(r.retryable).toBe(false);
  });

  it("History shows the reason on skipped rows, not only failed ones", () => {
    const page = readFileSync(`${process.cwd()}/src/app/admin/page.tsx`, "utf8");
    // Every row now shows what its status means (14 Dec: deliverystatus.ts); a
    // skipped row's meaning IS its reason, from explainSkip.
    const list = page.slice(page.indexOf("function CampaignRecipients"), page.indexOf("function CampaignRecipients") + 6000);
    expect(list).toMatch(/<p className="[^"]*">\{r\.meaning\}<\/p>/);
    expect(deliveryMeaning({ status: "skipped", ...explainSkip("opted out") }).meaning).toMatch(/opted out/);
  });
});

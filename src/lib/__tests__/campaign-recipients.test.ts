// The campaign dashboard, per person: status and times, how fast it was
// delivered and read, why it failed in plain words, and "Retry failed".
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { explainSendFailure } from "../sendfailure";
import { collapseRecipients, timingOf, retryPlan, pageRecipients, recipientsCsv, type LogRow } from "../campaignrecipients";

const read = (p: string) => readFileSync(`${process.cwd()}/${p}`, "utf8");
const row = (over: Partial<LogRow>): LogRow => ({
  campaign_id: "c1", phone: "919800000001", recipient_name: "Asha", status: "sent", error_detail: null,
  sent_at: "2026-11-25T10:00:00Z", delivered_at: null, read_at: null, ...over,
});

describe("why it failed, in plain words", () => {
  it.each([
    ["(#131049) This message was not delivered to maintain healthy ecosystem engagement.", /many marketing messages/, true],
    ["(#131026) Message undeliverable", /isn't on WhatsApp/, false],
    ["(#131050) User has stopped marketing messages", /turned off marketing/, false],
    ["(#132012) Parameter format does not match format in the created template", /image or a value/, true],
    ["(#131053) Media upload error", /couldn't download the header image/, true],
    ["(#131000) Something went wrong", /temporary/, true],
    ["", /no reason was reported/, true],
  ])("%s", (detail, meaning, retryable) => {
    const e = explainSendFailure(detail);
    expect(e.reason).toMatch(meaning);
    expect(e.fix.length).toBeGreaterThan(5);
    expect(e.retryable).toBe(retryable);
  });
});

describe("one row per person, best status wins", () => {
  it("a person who failed in one run and was read in another counts as read, with the read times", () => {
    const people = collapseRecipients([
      row({ campaign_id: "run1", status: "failed", error_detail: "(#131049) healthy ecosystem" }),
      row({ campaign_id: "run2", phone: "9800000001", status: "read", delivered_at: "2026-11-25T10:01:00Z", read_at: "2026-11-25T10:30:00Z" }),
      row({ phone: "919800000002", recipient_name: "Ravi", status: "failed", error_detail: "(#131026) undeliverable" }),
    ]);
    expect(people).toHaveLength(2);
    expect(people.find(p => p.name === "Asha")).toMatchObject({ status: "read", campaignId: "run2", reason: null });
    expect(people.find(p => p.name === "Ravi")).toMatchObject({ status: "failed", retryable: false, reason: expect.stringMatching(/isn't on WhatsApp/) });
  });

  it("a delivered receipt arriving on a later row still fills the time", () => {
    const [p] = collapseRecipients([row({ status: "delivered" }), row({ status: "sent", delivered_at: "2026-11-25T10:02:00Z" })]);
    expect(p.deliveredAt).toBe("2026-11-25T10:02:00Z");
  });
});

describe("how fast", () => {
  it("averages and the median, only over people with both times", () => {
    const t = timingOf(collapseRecipients([
      row({ phone: "911", status: "read", delivered_at: "2026-11-25T10:01:00Z", read_at: "2026-11-25T10:10:00Z" }),
      row({ phone: "912", status: "read", delivered_at: "2026-11-25T10:03:00Z", read_at: "2026-11-25T11:00:00Z" }),
      row({ phone: "913", status: "read", delivered_at: "2026-11-25T10:02:00Z", read_at: "2026-11-25T10:20:00Z" }),
      row({ phone: "914", status: "sent" }),
    ]));
    expect(t.avgToDeliveredMs).toBe(2 * 60_000);
    expect(t.medianToReadMs).toBe(20 * 60_000);
    expect(t.readSamples).toBe(3);
  });
  it("nothing delivered yet: no figure rather than zero", () => {
    expect(timingOf(collapseRecipients([row({})]))).toMatchObject({ avgToDeliveredMs: null, avgToReadMs: null });
  });
});

describe("Retry failed", () => {
  const people = collapseRecipients([
    row({ phone: "919800000001", status: "failed", error_detail: "(#131049) healthy ecosystem" }),
    row({ phone: "919800000002", status: "failed", error_detail: "(#131026) undeliverable" }),
    row({ phone: "919800000003", status: "failed", error_detail: "(#131000) glitch" }),
    row({ phone: "919800000004", status: "read" }),
  ]);
  it("sends only to failures a retry can fix, never to someone who opted out since", () => {
    const plan = retryPlan(people, new Set(["9800000003"]));
    expect(plan.send.map(p => p.phone)).toEqual(["919800000001"]);
    expect(plan.leftOut).toEqual(expect.arrayContaining([
      { reason: expect.stringMatching(/isn't on WhatsApp/), count: 1 },
      { reason: "Opted out since", count: 1 },
    ]));
  });

  const route = read("src/app/api/admin/campaigns/[id]/retry-failed/route.ts");
  it("retries as a new run in the SAME History entry, with the original's template, values, image and number", () => {
    expect(route).toContain("`retry-${run.id.replace(/-/g, \"\").slice(0, 12)}`");
    expect(route).toContain('await db().from("wa_campaigns").update({ series }).eq("id", run.id);');
    for (const f of ["templateName: run.templateName", "languageCode: run.languageCode", "variables: run.variables", "headerImageUrl: run.headerImageUrl", "channelId: run.channelId", "series,"]) expect(route, f).toContain(f);
  });
  it("each person keeps their own template values; numbers asked 200 at a time", () => {
    expect(route).toContain('.select("phone, variables").eq("campaign_id", run.id).in("phone", people.slice(i, i + 200)');
  });
  it("admins only, on the insights plan, and the plan is shown before anything is sent", () => {
    expect(route.match(/if \(!\(await requireAdmin\(\)\)\)/g)?.length).toBe(2);
    expect(route.match(/featureGate\("broadcast_insights"\)/g)?.length).toBe(2);
    const page = read("src/app/admin/page.tsx");
    expect(page.indexOf("retry-failed`).then(r => r.json())")).toBeLessThan(page.indexOf('retry-failed`, { method: "POST" })'));
    expect(page).toContain('confirmLabel: "Try again"');
  });
});

describe("the recipient list", () => {
  const all = collapseRecipients([
    row({ phone: "919800000001", recipient_name: "Asha", status: "read" }),
    row({ phone: "919800000002", recipient_name: "Ravi", status: "failed", error_detail: "(#131026) undeliverable" }),
    row({ phone: "919811111111", recipient_name: "Meera", status: "delivered" }),
  ]);
  it("filters by status, searches name or number, and counts every status", () => {
    expect(pageRecipients(all, { status: "failed" }).rows.map(r => r.name)).toEqual(["Ravi"]);
    expect(pageRecipients(all, { q: "meer" }).rows.map(r => r.name)).toEqual(["Meera"]);
    expect(pageRecipients(all, { q: "1111" }).rows.map(r => r.name)).toEqual(["Meera"]);
    expect(pageRecipients(all, {}).counts).toMatchObject({ all: 3, read: 1, delivered: 1, failed: 1 });
    expect(pageRecipients(all, {}).rows[0].status).toBe("failed");   // problems first
  });
  it("the CSV download gets every person, not just the first page of 200", () => {
    const many = Array.from({ length: 450 }, (_, i) => ({ ...all[0], phone: `91900000${String(i).padStart(4, "0")}`, name: `P${i}` }));
    expect(pageRecipients(many, { limit: 5000 }).rows).toHaveLength(200);       // a page stays capped
    expect(pageRecipients(many, { everyone: true }).rows).toHaveLength(450);
    expect(pageRecipients(many, { everyone: true, status: "failed" }).rows).toHaveLength(many.filter(r => r.status === "failed").length);
  });
  it("CSV: one line per person, and a value a spreadsheet would run as a formula is made inert", () => {
    const csv = recipientsCsv([{ ...all[0], name: "=HYPERLINK(\"x\")" }]);
    expect(csv.split("\n")[0]).toBe("Name,Phone,Status,What it means,Sent at,Delivered at,Read at,WhatsApp error");
    expect(csv).toContain(`"'=HYPERLINK(""x"")"`);
  });
});

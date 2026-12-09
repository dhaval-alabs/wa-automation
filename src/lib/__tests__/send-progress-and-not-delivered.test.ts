// 9 Dec 2026, after the Christmas offer: 4,942 people, ~800 still queued,
// ~3,800 held back for no opt-in, and nowhere to see how far a send had got.
//
// 1. A campaign still sending shows a bar: sent, held back, failed, waiting.
// 2. "Send again to the people who… didn't get it at all": failed (if a retry
//    can fix it), sent but never arrived (after an hour; it may still arrive
//    before that), and held back if what held them back is gone (an opt-in has
//    since been recorded). Never: opted out, not on WhatsApp, still no opt-in.
import { describe, it, expect, vi, beforeEach } from "vitest";
import { readFileSync } from "node:fs";
import { collapseRecipients, retryPlanFor, segmentRecipients, type LogRow } from "../campaignrecipients";

const read = (p: string) => readFileSync(`${process.cwd()}/${p}`, "utf8");
const NOW = Date.parse("2026-12-09T12:00:00Z");
const row = (o: Partial<LogRow>): LogRow => ({
  campaign_id: "run-1", phone: "919800000001", recipient_name: null, status: "sent",
  error_detail: null, sent_at: "2026-12-09T08:00:00Z", delivered_at: null, read_at: null, ...o,
});

describe("didn't get it at all", () => {
  const people = collapseRecipients([
    row({ phone: "919800000001", status: "failed", error_detail: "(#131049) This message was not delivered to maintain healthy ecosystem engagement." }),
    row({ phone: "919800000002", status: "failed", error_detail: "(#131026) Message undeliverable" }),
    row({ phone: "919800000003", status: "sent", sent_at: "2026-12-09T08:00:00Z" }),
    row({ phone: "919800000004", status: "sent", sent_at: "2026-12-09T11:40:00Z" }),
    row({ phone: "919800000005", status: "skipped", error_detail: "no opt-in on record" }),
    row({ phone: "919800000006", status: "skipped", error_detail: "no opt-in on record" }),
    row({ phone: "919800000007", status: "skipped", error_detail: "opted out" }),
    row({ phone: "919800000008", status: "skipped", error_detail: "opt-in check failed" }),
    row({ phone: "919800000009", status: "delivered" }),
    row({ phone: "919800000010", status: "read" }),
    row({ phone: "919800000011", status: "failed", error_detail: "(#131049) healthy ecosystem" }),
  ]);
  // 06 still has no opt-in; 05 has one now. 11 opted out since.
  const plan = retryPlanFor(people, "not_delivered", new Set(["9800000011"]), undefined, { noConsentLast10: new Set(["9800000006"]), now: NOW });

  it("sends to failures a retry can fix, old sends that never arrived, and people no longer held back", () => {
    expect(plan.send.map(r => r.phone).sort()).toEqual(["919800000001", "919800000003", "919800000005", "919800000008"]);
  });
  it("says who was left out and why", () => {
    const why = Object.fromEntries(plan.leftOut.map(l => [l.reason, l.count]));
    expect(why["Sent less than an hour ago. It may still arrive"]).toBe(1);
    expect(why["Still no opt-in on record"]).toBe(1);
    expect(why["Opted out"]).toBe(2);
    expect(Object.keys(why).some(k => /isn't on WhatsApp/.test(k))).toBe(true);
  });
  it("never anyone still waiting in the queue (a retry already on its way would send them it twice)", () => {
    const p = retryPlanFor(people, "not_delivered", new Set(), undefined, { noConsentLast10: new Set(), now: NOW, waitingLast10: new Set(["9800000005", "9800000001"]) });
    expect(p.send.map(r => r.phone)).not.toContain("919800000005");
    expect(p.send.map(r => r.phone)).not.toContain("919800000001");
    expect(p.leftOut).toContainEqual({ reason: "Already waiting to be sent", count: 2 });
    // Every group, not just this one.
    expect(retryPlanFor(people, "failed", new Set(), undefined, { waitingLast10: new Set(["9800000001"]) }).send.map(r => r.phone)).toEqual(["919800000011"]);
  });
  it("never includes anyone who got it", () => {
    expect(plan.send.some(r => r.status === "delivered" || r.status === "read")).toBe(false);
  });
  it("the Start a new broadcast list has the same people minus nobody it can't reach", () => {
    const list = segmentRecipients(people, "not_delivered", new Set(["9800000011"])).map(r => r.phone).sort();
    // A different message may be an update one, so no-opt-in people stay in; opted out and unreachable never do.
    expect(list).toEqual(["919800000001", "919800000003", "919800000004", "919800000005", "919800000006", "919800000008"]);
  });
});

const h = vi.hoisted(() => ({ counts: {} as Record<string, number>, calls: [] as string[] }));
vi.mock("../supabase", () => ({
  db: () => ({
    from: (table: string) => {
      const f: string[] = [table];
      const q: Record<string, unknown> = {
        select: () => q,
        in: (col: string, v: unknown[]) => { if (col === "status") f.push(`status in ${(v as string[]).join("|")}`); return q; },
        eq: (col: string, v: string) => { if (col === "status") f.push(`status=${v}`); return q; },
        then: (res: (v: unknown) => unknown) => { const k = f.join(" "); h.calls.push(k); return Promise.resolve({ count: h.counts[k] ?? 0, error: null }).then(res); },
      };
      return q;
    },
  }),
}));

describe("how far a send has got", () => {
  beforeEach(() => { h.counts = {}; h.calls = []; });
  it("counts sent, held back, failed and waiting", async () => {
    const { sendProgress } = await import("../sendprogress");
    h.counts = {
      "wa_send_queue status=pending": 800,
      "wa_send_log status in sent|delivered|read": 300,
      "wa_send_log status=failed": 20,
      "wa_send_log status=skipped": 3800,
    };
    expect(await sendProgress(["run-1"])).toEqual({ waiting: 800, sent: 300, failed: 20, heldBack: 3800 });
  });
  it("who is still waiting, by the last ten digits", async () => {
    const { waitingPhones } = await import("../sendprogress");
    expect(waitingPhones).toBeTypeOf("function");
  });
  it("nothing waiting: no bar, and nothing else is counted", async () => {
    const { sendProgress } = await import("../sendprogress");
    expect(await sendProgress(["run-1"])).toBeNull();
    expect(h.calls).toEqual(["wa_send_queue status=pending"]);
  });
});

describe("where it shows", () => {
  const page = read("src/app/admin/page.tsx");
  it("the campaign page shows the bar while sending, and refreshes it", () => {
    expect(read("src/app/api/admin/campaigns/[id]/funnel/route.ts")).toMatch(/progress: await sendProgress\(ids\)\.catch\(\(\) => null\)/);
    expect(page).toMatch(/stats\.progress && <SendProgressBar/);
    expect(page).toMatch(/waiting in the queue/);
  });
  it("History rows still sending show a thin bar, and the list refreshes while any does", () => {
    expect(read("src/app/api/admin/campaigns/route.ts")).toMatch(/sendProgress\(/);
    expect(page).toMatch(/c\.progress && \(/);
    expect(page).toMatch(/campaigns\.some\(c => c\.progress\)/);
  });
  it("Send again offers everyone who didn't get it, and the plan checks opt-ins for them", () => {
    expect(page).toMatch(/segment: "not_delivered"/);
    expect(read("src/app/api/admin/campaigns/[id]/retry-failed/route.ts")).toMatch(/segment === "not_delivered"[\s\S]{0,300}consentMissing/);
    expect(read("src/app/api/admin/campaigns/[id]/retry-failed/route.ts")).toMatch(/waitingLast10: await waitingPhones\(scope\.ids\)/);
    expect(read("src/app/api/admin/campaigns/[id]/funnel/route.ts")).toMatch(/"not_delivered"/);
  });
});

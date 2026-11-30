// One dashboard for a series: the fee-reminder sheet's sends, read as one campaign.
//
// History shows the sheet's sends as ONE entry, and opening it must show one
// dashboard, not a list of sends. The dashboard's readers take every run's id;
// a student reminded twice is two sends, a retry inside one run is still one.
import { describe, it, expect, vi, beforeEach } from "vitest";

type Log = { id: string; campaign_id: string; phone: string; status: string };
type Reason = { campaign_id: string; reason: string; count: number };

const h = vi.hoisted(() => ({ log: [] as Log[], reasons: [] as Reason[], inLists: [] as string[][] }));

vi.mock("../supabase", () => ({
  db: () => ({
    from(table: string) {
      const filters: ((r: Record<string, unknown>) => boolean)[] = [];
      let from = 0, to = Infinity, lim = Infinity;
      const rows = () => ((table === "wa_send_log" ? h.log : table === "wa_campaign_failure_reasons" ? h.reasons : []) as unknown as Record<string, unknown>[])
        .filter(r => filters.every(f => f(r)));
      const b = {
        select: () => b,
        eq(k: string, v: unknown) { filters.push(r => r[k] === v); return b; },
        in(k: string, vs: unknown[]) { h.inLists.push(vs as string[]); filters.push(r => vs.includes(r[k])); return b; },
        order: () => b,
        limit(n: number) { lim = n; return b; },
        range(a: number, z: number) { from = a; to = z; return b; },
        then(res: (v: unknown) => unknown) {
          return Promise.resolve({ data: rows().slice(from, Math.min(to + 1, from + lim)), error: null }).then(res);
        },
      };
      return b;
    },
  }),
  serviceDb: () => ({}),
}));

const { campaignFunnel, campaignFailureReasons } = await import("../store");

beforeEach(() => { h.log = []; h.reasons = []; h.inLists = []; });

describe("a dashboard over several runs", () => {
  it("counts each run's send to a student, and a retry inside a run once", async () => {
    h.log = [
      { id: "1", campaign_id: "run1", phone: "919876500001", status: "read" },
      { id: "2", campaign_id: "run1", phone: "+91 98765 00001", status: "sent" },   // a retry in run 1
      { id: "3", campaign_id: "run2", phone: "919876500001", status: "delivered" },   // the same student's next reminder
      { id: "4", campaign_id: "run2", phone: "919876500002", status: "failed" },
    ];
    expect(await campaignFunnel(["run1", "run2"])).toEqual({ total: 3, sent: 0, delivered: 1, read: 1, failed: 1, skipped: 0 });
    expect((await campaignFunnel("run1")).total).toBe(1);   // one campaign reads as before
  });

  it("a campaign and its retries: a person counts once, by their best result (30 Nov)", async () => {
    h.log = [
      { id: "1", campaign_id: "orig", phone: "919876500001", status: "failed" },
      { id: "2", campaign_id: "retry", phone: "919876500001", status: "sent" },     // the retry reached them
      { id: "3", campaign_id: "orig", phone: "919876500002", status: "failed" },
      { id: "4", campaign_id: "retry", phone: "919876500002", status: "failed" },   // failed again
    ];
    expect(await campaignFunnel(["orig", "retry"], { acrossRuns: true })).toEqual({ total: 2, sent: 1, delivered: 0, read: 0, failed: 1, skipped: 0 });
  });

  it("asks for a long series in chunks, so the ids never overflow the URL", async () => {
    const ids = Array.from({ length: 250 }, (_, i) => `run${i}`);
    h.log = ids.map((c, i) => ({ id: String(i), campaign_id: c, phone: `9198765${String(i).padStart(5, "0")}`, status: "delivered" }));
    expect((await campaignFunnel(ids)).delivered).toBe(250);
    expect(h.inLists.map(l => l.length)).toEqual([100, 100, 50]);
  });

  it("adds each failure reason up across runs, worst first", async () => {
    h.reasons = [
      { campaign_id: "run1", reason: "Not on WhatsApp", count: 2 },
      { campaign_id: "run2", reason: "Not on WhatsApp", count: 1 },
      { campaign_id: "run2", reason: "Re-engagement window", count: 4 },
      { campaign_id: "other", reason: "Not on WhatsApp", count: 50 },
    ];
    expect(await campaignFailureReasons(["run1", "run2"])).toEqual([
      { reason: "Re-engagement window", count: 4 },
      { reason: "Not on WhatsApp", count: 3 },
    ]);
  });
});

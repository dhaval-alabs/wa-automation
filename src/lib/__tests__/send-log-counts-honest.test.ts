// Two ways a campaign's numbers went wrong without anyone seeing (1 Dec):
//
// 1. Counting people stopped quietly at the first read error and returned what it
//    had: the drain then wrote that SHORT count onto the campaign (a 5,000-person
//    broadcast could read "1,000 sent"). A count that can't be read must fail,
//    and the drain and Stop must keep the last numbers instead of writing a wrong one.
// 2. Smart retargeting picked people by raw log rows, so someone who failed and
//    then went through was in "Failed" while the page counted them as read.
import { describe, it, expect, vi, beforeEach } from "vitest";
import { readFileSync } from "node:fs";

const h = vi.hoisted(() => ({
  log: [] as { campaign_id: string; phone: string; recipient_name: string; status: string }[],
  failOnPage: -1,
  optouts: [] as string[],
}));

vi.mock("../supabase", () => ({
  db: () => ({
    from: (table: string) => ({
      select() {
        const b = {
          eq() { return b; },
          in() { return b; },
          order() { return b; },
          async range(from: number, to: number) {
            if (table === "wa_optouts") return { data: from === 0 ? h.optouts.map(phone => ({ phone })) : [], error: null };
            if (table !== "wa_send_log") return { data: [], error: null };
            if (Math.floor(from / 1000) === h.failOnPage) return { data: null, error: { message: "canceling statement due to statement timeout" } };
            return { data: h.log.slice(from, to + 1), error: null };
          },
        };
        return b;
      },
    }),
  }),
  serviceDb: () => { throw new Error("not used"); },
}));

const { logCounts, retargetRecipients } = await import("../store");
const read = (p: string) => readFileSync(`${process.cwd()}/${p}`, "utf8");

beforeEach(() => { h.log = []; h.failOnPage = -1; h.optouts = []; });

describe("counting people never returns a short number", () => {
  it("a read error part-way through is an error, not a smaller count", async () => {
    h.log = Array.from({ length: 2500 }, (_, i) => ({ campaign_id: "c1", phone: `9198${String(i).padStart(8, "0")}`, recipient_name: "", status: "read" }));
    h.failOnPage = 1;
    await expect(logCounts("c1")).rejects.toThrow(/statement timeout/);
  });
  it("reads every page when nothing goes wrong", async () => {
    h.log = Array.from({ length: 2500 }, (_, i) => ({ campaign_id: "c1", phone: `9198${String(i).padStart(8, "0")}`, recipient_name: "", status: "read" }));
    await expect(logCounts("c1")).resolves.toMatchObject({ sent: 2500, read: 2500 });
  });
  it("the drain and Stop keep the last numbers when the count can't be read", () => {
    const drain = read("src/lib/campaign.ts");
    expect(drain).toContain("const counts = await logCounts(campaignId).catch(() => null);");
    expect(drain).toContain("...(counts ? { sentCount: counts.sent, failedCount: counts.failed } : {}),");
    expect(read("src/lib/broadcaststop.ts")).toContain("const counts = await logCounts(campaignId).catch(() => null);");
  });
});

describe("retargeting picks people by their best result", () => {
  it("someone who failed and then went through is not in 'Failed'", async () => {
    h.log = [
      { campaign_id: "c1", phone: "919800000001", recipient_name: "A", status: "failed" },
      { campaign_id: "c1", phone: "919800000001", recipient_name: "A", status: "read" },
      { campaign_id: "c1", phone: "919800000002", recipient_name: "B", status: "failed" },
      { campaign_id: "c1", phone: "919800000003", recipient_name: "C", status: "delivered" },
    ];
    expect((await retargetRecipients("c1", "failed")).map(r => r.fullName)).toEqual(["B"]);
    expect((await retargetRecipients("c1", "read")).map(r => r.fullName)).toEqual(["A"]);
    expect((await retargetRecipients("c1", "delivered_not_read")).map(r => r.fullName)).toEqual(["C"]);
  });
  it("in a recurring sender each run counts on its own, and a person is listed once", async () => {
    h.log = [
      { campaign_id: "run1", phone: "919800000001", recipient_name: "A", status: "failed" },
      { campaign_id: "run2", phone: "919800000001", recipient_name: "A", status: "read" },
      { campaign_id: "run3", phone: "919800000001", recipient_name: "A", status: "failed" },
    ];
    expect((await retargetRecipients(["run1", "run2", "run3"], "failed")).map(r => r.fullName)).toEqual(["A"]);
  });
  it("leaves out people who opted out, and reads past 1,000 rows", async () => {
    h.log = Array.from({ length: 1500 }, (_, i) => ({ campaign_id: "c1", phone: `9198${String(i).padStart(8, "0")}`, recipient_name: `P${i}`, status: "failed" }));
    h.optouts = ["919800000000"];
    const out = await retargetRecipients("c1", "failed");
    expect(out).toHaveLength(1499);
    expect(out.some(r => r.fullName === "P0")).toBe(false);
  });
});

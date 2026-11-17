// API rules timed from a time in the event ("1 day before mc_session_at"),
// and the optional re-check of a rule's conditions just before it sends.
//
// Built for the masterclass reminders (3 days / 1 day / 1 hour before the
// session) and the "verify your number" nudge, which must not go to someone
// who verified while it waited.
import { describe, it, expect, vi } from "vitest";

vi.mock("../supabase", () => ({ db: () => { throw new Error("no db in this test"); } }));

const NOW = Date.parse("2026-11-19T06:30:00Z");                 // 12:00 IST
const SESSION = "2026-11-22T13:30:00Z";                          // 19:00 IST, 3 days on
const rule = (p: Record<string, unknown> = {}) => ({
  delayValue: 1, delayUnit: "days" as const, windowStartHour: null, windowEndHour: null,
  anchorField: "mc_session_at", anchorDirection: "before" as const, recheckAtSend: false, conditions: [],
  ...p,
});

describe("computeRuleSchedule", () => {
  it("sends a 'before' rule that long before the time in the event", async () => {
    const { computeRuleSchedule } = await import("../apirules");
    expect(computeRuleSchedule(rule(), { mc_session_at: SESSION }, NOW))
      .toEqual({ sendAfter: "2026-11-21T13:30:00.000Z" });
  });

  it("sends an 'after' rule that long after it", async () => {
    const { computeRuleSchedule } = await import("../apirules");
    expect(computeRuleSchedule(rule({ anchorDirection: "after", delayValue: 2, delayUnit: "hours" }), { mc_session_at: SESSION }, NOW))
      .toEqual({ sendAfter: "2026-11-22T15:30:00.000Z" });
  });

  it("skips, never sends at once, when the event has no usable time", async () => {
    const { computeRuleSchedule } = await import("../apirules");
    expect(computeRuleSchedule(rule(), {}, NOW)).toEqual({ skip: expect.stringMatching(/no usable mc_session_at/) });
    expect(computeRuleSchedule(rule(), { mc_session_at: "next Sunday" }, NOW)).toEqual({ skip: expect.stringMatching(/no usable mc_session_at/) });
  });

  it("skips a 'before' reminder whose time has already passed", async () => {
    const { computeRuleSchedule } = await import("../apirules");
    const soon = new Date(NOW + 30 * 60_000).toISOString();
    expect(computeRuleSchedule(rule({ delayValue: 1, delayUnit: "hours" }), { mc_session_at: soon }, NOW))
      .toEqual({ skip: expect.stringMatching(/too late/) });
  });

  it("reads a time with Z, with +05:30, and with no zone (IST) as the same instant", async () => {
    const { computeRuleSchedule } = await import("../apirules");
    const a = computeRuleSchedule(rule(), { mc_session_at: "2026-11-22T13:30:00Z" }, NOW);
    const b = computeRuleSchedule(rule(), { mc_session_at: "2026-11-22T19:00:00+05:30" }, NOW);
    const c = computeRuleSchedule(rule(), { mc_session_at: "2026-11-22T19:00" }, NOW);
    expect(b).toEqual(a);
    expect(c).toEqual(a);
  });

  it("moves a 'before' reminder earlier, not later, to fit the send window", async () => {
    const { computeRuleSchedule } = await import("../apirules");
    // 1 hour before 07:00 IST is 06:00 IST; the window is 9-21 → previous day 21:00 IST.
    const early = "2026-11-22T01:30:00Z";   // 07:00 IST
    const r = computeRuleSchedule(rule({ delayValue: 1, delayUnit: "hours", windowStartHour: 9, windowEndHour: 21 }), { mc_session_at: early }, NOW);
    expect(r).toEqual({ sendAfter: "2026-11-21T15:30:00.000Z" });
  });

  it("keeps today's behaviour for a rule with no time field", async () => {
    const { computeRuleSchedule, computeSendAfter } = await import("../apirules");
    const plain = rule({ anchorField: null, anchorDirection: null, delayValue: 30, delayUnit: "minutes" });
    expect(computeRuleSchedule(plain, {}, NOW)).toEqual({ sendAfter: computeSendAfter(plain, NOW) });
  });
});

describe("sendTimeVerdict", () => {
  const contact = (verified: string) => ({ id: "c1", phone: "919000000001", name: "A", tags: [], attributes: { mc_verified: verified } });

  it("skips a 'before' reminder that waited in the queue past the time", async () => {
    const { sendTimeVerdict } = await import("../apirules");
    const past = new Date(NOW - 60_000).toISOString();
    expect(sendTimeVerdict(rule(), { mc_session_at: past }, null, NOW)).toEqual({ status: "skipped", detail: expect.stringMatching(/too late/) });
  });

  it("cancels a re-checked rule whose condition no longer holds", async () => {
    const { sendTimeVerdict } = await import("../apirules");
    const r = rule({ anchorField: null, anchorDirection: null, recheckAtSend: true, conditions: [{ source: "contact_attr", key: "mc_verified", op: "equals", value: "no" }] });
    expect(sendTimeVerdict(r, {}, contact("yes") as never, NOW)).toEqual({ status: "cancelled", detail: expect.stringMatching(/mc_verified/) });
    expect(sendTimeVerdict(r, {}, contact("no") as never, NOW)).toEqual({ send: true });
  });

  it("does not re-check a rule that did not ask for it", async () => {
    const { sendTimeVerdict } = await import("../apirules");
    const r = rule({ anchorField: null, anchorDirection: null, recheckAtSend: false, conditions: [{ source: "contact_attr", key: "mc_verified", op: "equals", value: "no" }] });
    expect(sendTimeVerdict(r, {}, contact("yes") as never, NOW)).toEqual({ send: true });
  });
});

describe("saving a rule before 0122 is applied", () => {
  it("retries without the timing columns when the database does not have them", async () => {
    vi.resetModules();
    const sent: Record<string, unknown>[] = [];
    vi.doMock("../supabase", () => ({
      db: () => {
        const q: Record<string, unknown> = {};
        q.from = () => q; q.eq = () => q; q.select = () => q; q.insert = (r: Record<string, unknown>) => { sent.push(r); return q; };
        q.update = (r: Record<string, unknown>) => { sent.push(r); return q; };
        q.single = async () => "anchor_field" in sent[sent.length - 1]
          ? { data: null, error: { code: "PGRST204", message: "Could not find the 'anchor_field' column" } }
          : { data: { id: "r1", name: "x", event_key: "e", template_name: "t", active: true }, error: null };
        return q;
      },
    }));
    const { saveRule } = await import("../apirules");
    const r = await saveRule({ id: "r1", name: "x", eventKey: "e", templateName: "t" });
    expect(r.id).toBe("r1");
    expect(sent).toHaveLength(2);
    expect("anchor_field" in sent[1]).toBe(false);
    vi.doUnmock("../supabase");
  });
});

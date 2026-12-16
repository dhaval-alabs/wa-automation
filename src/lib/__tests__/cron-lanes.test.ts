// The every-minute job, as cron-job.org sees it and as the leads feel it.
//
// 8 Dec 2026: cron-job.org waits at most 30 seconds, the job runs up to 45, so
// every run read "Failed (timeout)". Worse, the job runs its steps one after
// another against one deadline, and the drips and LeadSquared steps sit near
// the END — 336 LeadSquared updates, 194 chat summaries and 207 drip steps
// waited all afternoon while the earlier steps used the whole minute.
//
// So: answer the caller at once and work after the answer; run drips and
// LeadSquared in their own lane beside the rest, so no earlier step can starve
// them; and keep how long each step took, so the slow one can be found
// without access to the host's logs.
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { stepClock, slowestSteps, slowTick, SLOW_STEPS } from "../cronclock";

describe("step timings", () => {
  it("each lap is the time since the previous one", () => {
    let t = 1000;
    const c = stepClock(() => t);
    t = 1300; c.lap("broadcasts");
    t = 1350; c.lap("autoSends");
    t = 9350; c.lap("adRules");
    expect(c.steps).toEqual({ broadcasts: 300, autoSends: 50, adRules: 8000 });
  });

  it("the same step twice adds up", () => {
    let t = 0;
    const c = stepClock(() => t);
    t = 10; c.lap("a");
    t = 25; c.lap("a");
    expect(c.steps).toEqual({ a: 25 });
  });

  it("names the slowest steps first", () => {
    expect(slowestSteps({ a: 5, b: 9000, c: 300, d: 0 }, 2)).toEqual([["b", 9000], ["c", 300]]);
  });
});

describe("wiring", () => {
  const route = readFileSync("src/app/api/cron/process-queue/route.ts", "utf8");

  it("answers the caller at once and does the work after the answer", () => {
    expect(route).toMatch(/import \{[^}]*\bafter\b[^}]*\} from "next\/server"/);
    expect(route).toMatch(/after\(/);
    // ?wait=1 keeps the old behaviour for a person debugging a run.
    expect(route).toMatch(/searchParams\.get\("wait"\)/);
  });

  it("drips and LeadSquared run in their own lane, started before the broadcasts", () => {
    const lane = route.indexOf("const criticalLane = runCriticalLane(");
    expect(lane).toBeGreaterThan(-1);
    expect(lane).toBeLessThan(route.indexOf("await campaignsWithPending()"));
    expect(route).toMatch(/await criticalLane/);
    const laneBody = route.slice(route.indexOf("async function runCriticalLane("), route.indexOf("async function runPass("));
    for (const step of ["drainSequences(", "drainInactiveLeads(", "drainCrmSync(", "flushCrmSessions("]) {
      expect(laneBody).toContain(step);
      expect(route.split(step).length - 1).toBe(1);   // only in the lane, never twice
    }
  });

  // First live run, 8 Dec: 200+ drip steps were due, the drip step sent them one
  // by one without looking at the clock, and the LeadSquared step behind it in
  // the same lane never got a turn (336 updates, 0 attempts).
  it("inside the lane, drips and LeadSquared run side by side, not one after the other", () => {
    const laneBody = route.slice(route.indexOf("async function runCriticalLane("), route.indexOf("async function runPass("));
    expect(laneBody).toMatch(/Promise\.all\(\[/);
    expect(laneBody).toMatch(/drainSequences\(100, deadlineAt\)/);
  });

  // Second live run: the LeadSquared update queue (300+) used the lane's whole
  // budget and the chat-summary flush behind it got 0 ms, run after run.
  it("LeadSquared updates and LeadSquared chat summaries each get their own track", () => {
    const laneBody = route.slice(route.indexOf("async function runCriticalLane("), route.indexOf("async function runPass("));
    const tracks = laneBody.split("(async () => {").slice(1);
    expect(tracks.length).toBe(3);
    expect(tracks.filter(t => t.includes("drainCrmSync(")).length).toBe(1);
    expect(tracks.filter(t => t.includes("flushCrmSessions(")).length).toBe(1);
    expect(tracks.find(t => t.includes("drainCrmSync("))).not.toContain("flushCrmSessions(");
  });

  it("the drip step stops at the deadline instead of sending until the host kills it", () => {
    const seq = readFileSync("src/lib/sequences.ts", "utf8");
    expect(seq).toMatch(/export async function drainSequences\(max = 100, deadlineAt = Number\.POSITIVE_INFINITY\)/);
    const body = seq.slice(seq.indexOf("export async function drainSequences("));
    const loop = body.slice(body.indexOf("for (const enr of"), body.indexOf("for (const enr of") + 400);
    expect(loop).toMatch(/if \(Date\.now\(\) > deadlineAt\) break;/);
  });

  // The timings this file added found it on the first run: flow reminders took
  // 88s of a 92s run. It read up to 500 flow sessions and fetched each one's
  // chat with its own query — most only to skip it (window long closed).
  it("flow reminders fetch the chats in a few batched queries, not one per session", () => {
    const fe = readFileSync("src/lib/flowengine.ts", "utf8");
    const fn = fe.slice(fe.indexOf("export async function drainFlowReminders("));
    const body = fn.slice(0, fn.indexOf("\n}\n"));
    expect(body).toMatch(/\.from\("wa_conversations"\)\.select\("\*"\)\.in\("id", /);
    expect(body).not.toMatch(/\.from\("wa_conversations"\)\.select\("\*"\)\.eq\("id", convKey\)\.maybeSingle\(\)/);
  });

  it("flow reminders stop at the deadline, and the cron passes it", () => {
    const fe = readFileSync("src/lib/flowengine.ts", "utf8");
    expect(fe).toMatch(/export async function drainFlowReminders\(max = 50, deadlineAt = Number\.POSITIVE_INFINITY\)/);
    const fn = fe.slice(fe.indexOf("export async function drainFlowReminders("));
    const loop = fn.slice(fn.indexOf("for (const s of data ?? [])"), fn.indexOf("for (const s of data ?? []") + 200);
    expect(loop).toMatch(/if \(Date\.now\(\) > deadlineAt\) break;/);
    expect(route).toMatch(/drainFlowReminders\(50, deadlineAt\)/);
  });

  it("keeps the last run's step timings where they can be read without host logs", () => {
    expect(route).toMatch(/setPlatformSetting\("cron_last_run"/);
    expect(route).toMatch(/stepMs/);
  });
});

// 16 Dec 2026: the job runs every minute, all day, for every business, and an
// idle run still took ~5.5 s. Several of its steps limit themselves to once an
// hour, once every few hours or once a day, so asking them every minute was
// spent only on finding out "not yet". They are asked every fifth minute. Every
// step that sends something, or that a person waits on, is still asked every
// minute.
describe("pacing", () => {
  const route = readFileSync("src/app/api/cron/process-queue/route.ts", "utf8");
  const at = (iso: string) => Date.parse(iso);

  it("a slow tick is one minute in five, by the clock", () => {
    expect(slowTick(at("2026-12-16T08:00:31Z"))).toBe(true);
    expect(slowTick(at("2026-12-16T08:05:02Z"))).toBe(true);
    expect(slowTick(at("2026-12-16T08:01:08Z"))).toBe(false);
    expect(slowTick(at("2026-12-16T08:04:59Z"))).toBe(false);
  });

  it("only self-limiting steps wait for it", () => {
    expect([...SLOW_STEPS].sort()).toEqual(["botResume", "dailyDigest", "escalationSweep", "health", "igTokens", "kbSync", "adsArchive"].sort());
    const guard = (job: string) => {
      const i = route.indexOf(`await ${job}(`);
      expect(i, job).toBeGreaterThan(0);
      return route.slice(route.lastIndexOf("if (Date.now() < deadlineAt", i), i);
    };
    for (const job of ["refreshDueUrlDocuments", "drainIgTokenRefresh", "drainAdsSnapshot", "drainHealthAlerts", "drainEscalationSweep", "drainBotResume", "drainDailyDigest"]) {
      expect(guard(job), job).toMatch(/&& slow\)/);
    }
    for (const job of ["drainAutoSends", "drainRuleSends", "drainFlowReminders", "drainAdRules", "drainAbandonedCarts", "drainSheetRows", "drainAiFollowups", "drainCrmOwnerSync", "runStagePoll"]) {
      expect(guard(job), job).not.toMatch(/slow/);
    }
  });

  it("the tick decides once, and every business's pass gets the same answer", () => {
    expect(route).toMatch(/const slow = slowTick\(startedAt\)/);
    expect(route).toContain("runPass(deadlineAt, id, slow)");
  });

  it("once-a-tick housekeeping and billing wait for it too", () => {
    expect(route).toMatch(/if \(slow\) \{[\s\S]{0,200}await pruneEphemeral\(\)/);
    expect(route).toMatch(/if \(slow\) \{[\s\S]{0,1200}runStorageHousekeeping\(/);
    expect(route).toMatch(/if \(slow\) try \{\s*const r = await advanceBilling\(\)/);
  });
});

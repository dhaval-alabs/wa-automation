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
import { stepClock, slowestSteps } from "../cronclock";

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

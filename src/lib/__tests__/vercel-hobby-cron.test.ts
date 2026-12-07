// Mindbird moves to a Vercel Hobby project (7 Dec 2026). Hobby refuses any
// deploy whose vercel.json has a cron that runs more than once a day:
//   "Hobby accounts are limited to daily cron jobs. This cron expression
//    (* * * * *) would run more than once per day."
// So the queue is driven from OUTSIDE Vercel (an every-minute pinger, with the
// GitHub Actions workflow as backup), never by a vercel.json schedule.
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";

const ROOT = process.cwd();

/** True when a 5-field cron expression can fire more than once in a day. */
function moreThanDaily(expr: string): boolean {
  const [min, hour] = expr.trim().split(/\s+/);
  const single = (f: string) => /^\d+$/.test(f);
  return !(single(min) && single(hour));
}

describe("vercel.json works on a Hobby plan", () => {
  it("has no cron that runs more than once a day", () => {
    const f = path.join(ROOT, "vercel.json");
    if (!fs.existsSync(f)) return;
    const crons: { schedule: string }[] = JSON.parse(fs.readFileSync(f, "utf8")).crons ?? [];
    expect(crons.filter(c => moreThanDaily(c.schedule)).map(c => c.schedule)).toEqual([]);
  });
  it("the check itself tells daily from sub-daily", () => {
    expect(moreThanDaily("* * * * *")).toBe(true);
    expect(moreThanDaily("*/5 * * * *")).toBe(true);
    expect(moreThanDaily("0 */2 * * *")).toBe(true);
    expect(moreThanDaily("0 3 * * *")).toBe(false);
  });
});

describe("the queue is still driven from outside Vercel", () => {
  it("the GitHub pinger exists and reads CRON_URL, so it can follow the domain", () => {
    const wf = fs.readFileSync(path.join(ROOT, ".github/workflows/cron.yml"), "utf8");
    expect(wf).toContain("vars.CRON_URL");
    expect(wf).toContain("/api/cron/process-queue");
  });
});

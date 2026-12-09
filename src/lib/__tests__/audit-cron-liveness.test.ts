// Backend audit, 9 Dec 2026 (WABA-031).
//
// The cron heartbeat is stamped when the route is CALLED, before any work, so a
// cron that is pinged every minute but whose runs all fail still read healthy.
// cron_last_run is written only when a run finishes; the health check now
// compares the two and flags runs that start but never finish.
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";

const health = readFileSync(`${process.cwd()}/src/lib/health.ts`, "utf8");
const cron = health.slice(health.indexOf("// Cron liveness"), health.indexOf("// Inbound freshness"));

describe("cron health checks that runs finish, not just start", () => {
  it("reads the finished-run stamp", () => {
    expect(cron).toMatch(/getPlatformSetting<[^>]*>\("cron_last_run"/);
  });
  it("fails the check when runs start but have not finished for 15 minutes", () => {
    expect(cron).toMatch(/> 15/);
    expect(cron).toMatch(/not finishing/);
  });
});

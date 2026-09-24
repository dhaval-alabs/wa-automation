// A claim nobody ever came back for.
//
// drainRuleSends claims a row pending → sending and writes a terminal status
// once the send returns. Kill the process in between — maxDuration, a deploy
// mid-drain, an OOM — and the row stays `sending` for good, because the drain
// only ever selects `pending`.
//
// The cost is not one lost send. The frequency cap counts pending/sending/sent,
// so one stranded row suppresses that rule for that phone for the whole cap
// window: a lead who filled in the form is never welcomed, never retried, and
// nothing says so.
//
// Both other queues here already solve this — wa_send_queue reclaims after
// CLAIM_TTL_MS, wa_sequence_enrollments takes a lease. This was the exception.
import { describe, it, expect, beforeEach, vi } from "vitest";

type Call = { fn: string; args: unknown[] };
let calls: Call[] = [];
let updates: Call[][] = [];

// Records the filter chain of each .update() separately, so a test can assert
// what a given statement would actually have matched.
function chain() {
  let current: Call[] | null = null;
  const o: Record<string, unknown> = {};
  for (const m of ["from", "eq", "or", "lt", "gte", "lte", "select", "order", "limit", "not", "in", "insert"]) {
    o[m] = (...args: unknown[]) => {
      calls.push({ fn: m, args });
      if (current) current.push({ fn: m, args });
      return o;
    };
  }
  o.update = (...args: unknown[]) => {
    current = [{ fn: "update", args }];
    updates.push(current);
    calls.push({ fn: "update", args });
    return o;
  };
  o.maybeSingle = async () => ({ data: null, error: null });
  o.then = (res: (v: unknown) => unknown) => Promise.resolve({ data: [], error: null }).then(res);
  return o;
}
vi.mock("../supabase", () => ({ db: () => chain(), serviceDb: () => chain(), tenantDb: () => chain() }));

const NOW = new Date("2026-09-24T12:00:00Z");
const arg = (u: Call[], fn: string) => u.find(c => c.fn === fn)?.args;
const patch = (u: Call[]) => u[0].args[0] as Record<string, unknown>;

beforeEach(() => { calls = []; updates = []; });

describe("reclaiming a stalled claim", () => {
  it("only ever touches rows that are stuck in `sending`", async () => {
    const { reclaimStalledRuleSends } = await import("../apirules");
    await reclaimStalledRuleSends(NOW);
    expect(updates.length).toBe(2);
    for (const u of updates) {
      expect(arg(u, "eq")).toEqual(["status", "sending"]);
    }
  });

  it("waits the same fifteen minutes the broadcast queue waits", async () => {
    // Not a third opinion about when a claim is abandoned — CLAIM_TTL_MS in
    // store.ts and the 15-minute interval in 0072 are the other two.
    const { reclaimStalledRuleSends } = await import("../apirules");
    await reclaimStalledRuleSends(NOW);
    const cutoff = new Date(NOW.getTime() - 15 * 60_000).toISOString();
    for (const u of updates) {
      expect(String(arg(u, "or")?.[0])).toContain(`processed_at.lt.${cutoff}`);
    }
  });

  it("includes claims with no timestamp at all — the ones stuck longest", async () => {
    // Rows claimed before the claim stamped processed_at. A `lt` alone is false
    // for NULL, so leaving this out would strand exactly the oldest rows for
    // ever while appearing to fix the problem.
    const { reclaimStalledRuleSends } = await import("../apirules");
    await reclaimStalledRuleSends(NOW);
    for (const u of updates) {
      expect(String(arg(u, "or")?.[0])).toContain("processed_at.is.null");
    }
  });

  it("puts a recent one back to pending, and retires one that has been due a day", async () => {
    const { reclaimStalledRuleSends } = await import("../apirules");
    await reclaimStalledRuleSends(NOW);
    const abandonCutoff = new Date(NOW.getTime() - 24 * 3600_000).toISOString();

    const retire = updates.find(u => patch(u).status === "failed")!;
    const requeue = updates.find(u => patch(u).status === "pending")!;
    expect(retire, "a hopeless row is given a terminal status").toBeTruthy();
    expect(requeue, "a recent row goes back in the queue").toBeTruthy();

    // Disjoint by construction: below the cutoff is retired, at or above it is
    // retried. No row can be caught by both, in either order.
    expect(arg(retire, "lt")).toEqual(["send_after", abandonCutoff]);
    expect(arg(requeue, "gte")).toEqual(["send_after", abandonCutoff]);
  });

  it("says why, on both paths — a status with no reason is a dead end", async () => {
    const { reclaimStalledRuleSends } = await import("../apirules");
    await reclaimStalledRuleSends(NOW);
    for (const u of updates) {
      expect(String(patch(u).detail ?? "")).toMatch(/claim|abandoned/i);
    }
  });

  it("survives the table not existing, like the drain it runs inside", async () => {
    vi.doMock("../supabase", () => ({
      db: () => { throw new Error("relation \"wa_rule_sends\" does not exist"); },
      serviceDb: () => chain(), tenantDb: () => chain(),
    }));
    vi.resetModules();
    const { reclaimStalledRuleSends } = await import("../apirules");
    await expect(reclaimStalledRuleSends(NOW)).resolves.toEqual({ requeued: 0, abandoned: 0 });
    vi.doUnmock("../supabase");
    vi.resetModules();
  });
});

describe("the claim that made it recoverable", () => {
  it("stamps when the claim was taken, not just that it was taken", async () => {
    // Without this there is no way to tell a claim left by a dead runner from
    // one taken a second ago, and the reclaim above has nothing to measure.
    const src = await import("fs").then(fs => fs.readFileSync("src/lib/apirules.ts", "utf8"));
    const claim = src.slice(src.indexOf("Atomic claim"), src.indexOf("Atomic claim") + 400);
    expect(claim).toMatch(/status:\s*"sending",\s*processed_at:/);
  });
});

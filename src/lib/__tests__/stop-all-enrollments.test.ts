// Stopping every journey a lead is on, the moment they answer.
//
// The drain loop's own reply check would stop each journey when it NEXT comes
// due — which can be five days away, during which the portal still shows the
// lead as being nurtured. This is the immediate version, so it is also the one
// that has to get the query right.
//
// Found by mutation testing: nothing exercised this function at all, so the
// `status = active` filter could be deleted without a single test noticing.
import { describe, it, expect, vi, beforeEach } from "vitest";

type Call = { table: string; patch: Record<string, unknown>; eqs: [string, unknown][] };
let calls: Call[] = [];
let rows: { id: string }[] = [];

function chain(table: string) {
  const c: Call = { table, patch: {}, eqs: [] };
  const o: Record<string, unknown> = {
    update: (p: Record<string, unknown>) => { c.patch = p; calls.push(c); return o; },
    eq: (k: string, v: unknown) => { c.eqs.push([k, v]); return o; },
    select: () => Promise.resolve({ data: rows, error: null }),
  };
  return o;
}
vi.mock("../supabase", () => ({ db: () => ({ from: (t: string) => chain(t) }) }));
vi.mock("../leadsquared", () => ({ pushWaActivity: async () => undefined }));
vi.mock("../lanes", () => ({
  leadLane: async () => "marketing", laneAllows: () => true,
  isLane: () => false, isAidaStage: () => false,
}));

import { stopAllEnrollments } from "../sequences";

beforeEach(() => { calls = []; rows = [{ id: "e1" }, { id: "e2" }]; });

describe("stopAllEnrollments", () => {
  it("writes to the enrolments table", async () => {
    await stopAllEnrollments("919000000001");
    expect(calls).toHaveLength(1);
    expect(calls[0].table).toBe("wa_sequence_enrollments");
  });

  it("marks them stopped and stamps the time", async () => {
    await stopAllEnrollments("919000000001");
    expect(calls[0].patch.status).toBe("stopped");
    expect(typeof calls[0].patch.updated_at).toBe("string");
  });

  it("filters by the lead's phone", async () => {
    await stopAllEnrollments("919000000001");
    expect(calls[0].eqs).toContainEqual(["phone", "919000000001"]);
  });

  it("filters to ACTIVE only — a replay must not resurrect a finished journey", async () => {
    // Without this, a redelivered webhook re-stops completed and already
    // stopped rows, and the returned count lies about what just happened.
    await stopAllEnrollments("919000000001");
    expect(calls[0].eqs).toContainEqual(["status", "active"]);
  });

  it("returns how many journeys it actually stopped", async () => {
    rows = [{ id: "a" }, { id: "b" }, { id: "c" }];
    expect(await stopAllEnrollments("91900")).toBe(3);
  });

  it("returns 0 when the lead was on nothing — the honest answer on a retry", async () => {
    rows = [];
    expect(await stopAllEnrollments("91900")).toBe(0);
  });
});

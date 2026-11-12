// A journey somebody already finished must not start again on its own.
//
// Agreed in the 29 September meeting: the drip fires when a lead is moved to
// "Not Reachable", and LeadSquared fires a webhook on EVERY stage change while
// remembering no earlier state. The enrolment write is an upsert on
// (sequence_id, phone), so without a guard the second move resets
// current_step to 0 and status to active — sending the whole four-week
// sequence again, opening with a greeting the lead has already had.
//
// The worse case is `stopped`, which is the status a REPLY sets. Resurrecting
// that row restarts messages to somebody who answered and was handed to a
// counsellor, undoing the reply-stop entirely.
import { describe, it, expect, vi, beforeEach } from "vitest";

let priorStatus: string | null = null;
let upserted = 0;

// Table-aware, and thenable. An earlier draft tried vi.spyOn on
// getSequenceSteps, which does nothing: enroll() calls it as a
// module-internal reference, not through the module object, so the spy is
// never consulted and every enrolment was refused for having no steps.
const STEPS = [{ id: "st1", step_index: 0, delay_minutes: 0, action: { type: "text", text: "hi" } }];

function chain(table: string) {
  // `.neq` is only used by the "is this lead on another journey" guard, so it
  // doubles as the discriminator between the two enrolment reads — the rows
  // for one are not the rows for the other.
  let otherJourneys = false;
  const rows = () => {
    if (table === "wa_sequence_steps") return STEPS;
    if (table === "wa_sequence_enrollments") {
      if (otherJourneys) return [];                      // not on anything else
      return priorStatus ? [{ status: priorStatus }] : [];
    }
    return [];
  };
  const result = () => ({ data: rows(), error: null, count: rows().length });
  const o: Record<string, unknown> = {
    select: () => o,
    eq: () => o,
    neq: () => { otherJourneys = true; return o; },
    order: () => o,
    limit: () => o,
    upsert: async () => { upserted++; return { data: null, error: null }; },
    update: () => o,
    single: async () => ({ data: { id: "s1", name: "RNR nurture", platform: "whatsapp" }, error: null }),
    maybeSingle: async () => ({ data: { id: "s1", name: "RNR nurture", platform: "whatsapp" }, error: null }),
    then: (res: (v: unknown) => unknown) => Promise.resolve(result()).then(res),
  };
  return o;
}
vi.mock("../supabase", () => ({ db: () => ({ from: (t: string) => chain(t) }) }));
vi.mock("../leadsquared", () => ({ pushWaActivity: async () => undefined }));
vi.mock("../lanes", () => ({
  leadLane: async () => "marketing", laneAllows: () => true,
  isLane: () => false, isAidaStage: () => false,
}));

import * as seq from "../sequences";

beforeEach(() => { priorStatus = null; upserted = 0; });

const withSteps = () => undefined;   // the chain serves them

describe("enroll — a finished journey stays finished", () => {
  it("enrols a lead who has never been on it", async () => {
    withSteps();
    const r = await seq.enroll("s1", { phone: "919000000001" });
    expect(r.enrolled).toBe(true);
    expect(upserted).toBe(1);
  });

  it("REFUSES a lead whose enrolment already completed", async () => {
    withSteps();
    priorStatus = "completed";
    const r = await seq.enroll("s1", { phone: "919000000001" });
    expect(r.enrolled).toBe(false);
    expect(upserted).toBe(0);
    expect(r.reason).toMatch(/already been through/i);
  });

  it("REFUSES a lead whose enrolment was STOPPED by a reply", async () => {
    // The important one. Restarting this undoes the reply-stop.
    withSteps();
    priorStatus = "stopped";
    const r = await seq.enroll("s1", { phone: "919000000001" });
    expect(r.enrolled).toBe(false);
    expect(upserted).toBe(0);
  });

  // The re-upsert was not harmless: it put the row back to step 0. On
  // 6 November a catch-up pass re-applied leads already on the stage and four
  // of them were sent the opening message again, with the journey repeating.
  it("leaves a lead who is part-way through exactly where they are", async () => {
    withSteps();
    priorStatus = "active";
    const r = await seq.enroll("s1", { phone: "919000000001" });
    expect(r.enrolled).toBe(false);
    expect(r.reason).toMatch(/already part-way through/);
    expect(upserted).toBe(0);
  });

  it("restart:true overrides it, for triggers that genuinely recur", async () => {
    // A cart abandoned twice is two abandonments; a keyword typed again is a
    // deliberate second request.
    withSteps();
    priorStatus = "completed";
    const r = await seq.enroll("s1", { phone: "919000000001", restart: true });
    expect(r.enrolled).toBe(true);
    expect(upserted).toBe(1);
  });

  it("the reason names the journey, so the log says which one", async () => {
    withSteps();
    priorStatus = "completed";
    const r = await seq.enroll("s1", { phone: "91900" });
    expect(r.reason).toContain("RNR nurture");
  });
});

// ── The call sites ─────────────────────────────────────────────────────────
//
// The guard only helps if the stage-driven paths actually use the default.
// Source-level, because driving the LSQ webhook needs signatures and a CRM.
describe("stage-driven callers do NOT pass restart", () => {
  const read = (p: string) =>
    require("fs").readFileSync(require("path").join(process.cwd(), p), "utf-8") as string;

  it("the LeadSquared webhook enrols without restart", () => {
    const src = read("src/app/api/webhooks/leadsquared/route.ts");
    for (const m of src.match(/enroll\([^)]*\)/g) ?? []) {
      expect(m, `stage-driven enrol must not restart: ${m}`).not.toMatch(/restart/);
    }
  });

  it("the pipeline stage entry enrols without restart", () => {
    const src = read("src/lib/pipeline.ts");
    for (const m of src.match(/enroll\([^)]*\)/g) ?? []) {
      expect(m).not.toMatch(/restart/);
    }
  });

  it("the deliberate ones DO pass restart", () => {
    // A test tool that refuses its second run is useless, and an operator
    // hand-picking a segment means it.
    expect(read("src/app/api/admin/sequences/test-enroll/route.ts")).toMatch(/restart: true/);
    expect(read("src/app/api/admin/leadsquared/enroll/route.ts")).toMatch(/restart: true/);
  });
});

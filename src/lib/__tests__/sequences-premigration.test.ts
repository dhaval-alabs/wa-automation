// Saving a journey when migration 0100 has not been applied yet.
//
// A deploy lands the moment main is pushed; a migration is run by a person,
// later. 0092 onwards were still pending when the lanes shipped, so for some
// window the code writes `team` and `aida_stage` to a table that has neither.
//
// Postgres fails the WHOLE statement on an unknown column. Without a ladder
// that means every sequence save in the portal breaks — not the new fields
// degrading, the entire feature — until somebody notices and runs the SQL.
import { describe, it, expect, vi, beforeEach } from "vitest";

type Attempt = { table: string; payload: Record<string, unknown> };
let attempts: Attempt[] = [];
let columnsExist = true;

const MISSING = { code: "42703", message: 'column "team" of relation "wa_sequences" does not exist' };

function chain(table: string) {
  let payload: Record<string, unknown> = {};
  let op: "insert" | "update" | null = null;
  const result = () => {
    const known = ["team", "aida_stage"].some(c => c in payload);
    if (!columnsExist && known) return { data: null, error: MISSING };
    return { data: { id: "s1", name: payload.name ?? "x", ...payload }, error: null };
  };
  const o: Record<string, unknown> = {
    insert: (p: Record<string, unknown>) => { op = "insert"; payload = p; attempts.push({ table, payload: p }); return o; },
    update: (p: Record<string, unknown>) => { op = "update"; payload = p; attempts.push({ table, payload: p }); return o; },
    select: () => o,
    eq: () => o,
    single: async () => result(),
    maybeSingle: async () => result(),
    then: (res: (v: unknown) => unknown) => Promise.resolve(op ? result() : { data: [], error: null }).then(res),
  };
  return o;
}
vi.mock("../supabase", () => ({ db: () => ({ from: (t: string) => chain(t) }) }));
vi.mock("../leadsquared", () => ({ pushWaActivity: async () => undefined }));
vi.mock("../lanes", () => ({
  leadLane: async () => "marketing", laneAllows: () => true,
  isLane: (v: unknown) => v === "marketing" || v === "sales",
  isAidaStage: (v: unknown) => typeof v === "string" && ["attention","interest","desire","action","retention"].includes(v),
}));

import { createSequence, updateSequence } from "../sequences";

beforeEach(() => { attempts = []; columnsExist = true; });

describe("when 0100 IS applied", () => {
  it("stores the lane and the stage", async () => {
    await createSequence({ name: "Hot lead nurture", team: "sales", aidaStage: "desire" });
    expect(attempts).toHaveLength(1);
    expect(attempts[0].payload).toMatchObject({ team: "sales", aida_stage: "desire" });
  });
});

describe("when 0100 is NOT applied yet", () => {
  beforeEach(() => { columnsExist = false; });

  it("still creates the journey, unfiled", async () => {
    // Which is exactly how every sequence behaved before the lanes existed.
    const seq = await createSequence({ name: "Hot lead nurture", team: "sales", aidaStage: "desire" });
    expect(seq.name).toBe("Hot lead nurture");
    expect(attempts).toHaveLength(2);                       // tried rich, fell back
    expect(attempts[1].payload).not.toHaveProperty("team");
    expect(attempts[1].payload).toMatchObject({ name: "Hot lead nurture" });
  });

  it("still saves an EDIT, keeping every field the table does have", async () => {
    // The dangerous one: without this, renaming a sequence or switching it off
    // would fail because the form also submits a lane.
    await updateSequence("s1", { name: "Renamed", active: false, team: "sales", aidaStage: "desire" });
    expect(attempts).toHaveLength(2);
    expect(attempts[1].payload).toEqual({ name: "Renamed", active: false });
  });

  it("does not fire a pointless second write when the lane was all there was", async () => {
    await updateSequence("s1", { team: "sales" });
    expect(attempts).toHaveLength(1);
  });
});

describe("a real database error is not swallowed", () => {
  it("throws rather than retrying, so a genuine failure still surfaces", async () => {
    // The ladder must key on the missing-column codes only. Retrying on any
    // error would turn a constraint violation into a silent half-write.
    vi.resetModules();
    vi.doMock("../supabase", () => ({
      db: () => ({ from: () => ({
        insert: () => ({ select: () => ({ single: async () => ({ data: null, error: { code: "23505", message: "duplicate key" } }) }) }),
      }) }),
    }));
    const { createSequence: create } = await import("../sequences");
    await expect(create({ name: "dupe", team: "sales" })).rejects.toMatchObject({ code: "23505" });
    vi.doUnmock("../supabase");
    vi.resetModules();
  });
});

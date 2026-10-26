// Storing and reading each queued recipient's own template values.
//
// Normal broadcasts never write the `variables` column, so they behave exactly
// as before — including on a database where migration 0112 has not run yet.
// A per-recipient broadcast on such a database fails at enqueue time instead of
// going out with the wrong values.
import { describe, it, expect, vi, beforeEach } from "vitest";

const h = vi.hoisted(() => ({
  upserted: [] as Record<string, unknown>[],
  columnMissing: false,
  stored: [] as { id: string; variables: string[] | null }[],
}));

vi.mock("../supabase", () => ({
  db: () => ({
    from: () => ({
      upsert: (rows: Record<string, unknown>[]) => ({
        select: async () => {
          if (h.columnMissing && rows.some(r => "variables" in r)) return { data: null, error: { code: "PGRST204", message: "Could not find the 'variables' column" } };
          h.upserted.push(...rows);
          return { data: rows.map((_r, i) => ({ id: `q${i}` })), error: null };
        },
      }),
      select: () => ({
        in: async (_k: string, ids: string[]) => h.columnMissing
          ? { data: null, error: { code: "42703", message: "column wa_send_queue.variables does not exist" } }
          : { data: h.stored.filter(s => ids.includes(s.id)), error: null },
      }),
    }),
  }),
  serviceDb: () => ({}),
}));

const { enqueue, queueVariables } = await import("../store");

beforeEach(() => { h.upserted = []; h.columnMissing = false; h.stored = []; });

describe("enqueue", () => {
  it("stores a recipient's own values, and writes no column for one without", async () => {
    await enqueue("c1", [
      { phone: "919876500001", fullName: "Asha", variables: ["Asha", "19,080"] },
      { phone: "919876500002", fullName: "Rahul" },
    ]);
    expect(h.upserted[0]).toMatchObject({ phone: "919876500001", variables: ["Asha", "19,080"] });
    expect("variables" in h.upserted[1]).toBe(false);
  });

  it("an ordinary broadcast works before the migration", async () => {
    h.columnMissing = true;
    expect(await enqueue("c1", [{ phone: "919876500002", fullName: "Rahul" }])).toBe(1);
  });

  it("a per-recipient broadcast before the migration fails instead of sending wrong values", async () => {
    h.columnMissing = true;
    await expect(enqueue("c1", [{ phone: "919876500001", fullName: "Asha", variables: ["Asha"] }])).rejects.toThrow();
  });
});

describe("queueVariables", () => {
  it("returns the values stored for the claimed rows", async () => {
    h.stored = [{ id: "q1", variables: ["Asha", "19,080"] }, { id: "q2", variables: null }, { id: "q3", variables: ["x"] }];
    const m = await queueVariables(["q1", "q2"]);
    expect([...m]).toEqual([["q1", ["Asha", "19,080"]]]);
  });

  it("is empty, not an error, before the migration", async () => {
    h.columnMissing = true;
    expect((await queueVariables(["q1"])).size).toBe(0);
  });
});

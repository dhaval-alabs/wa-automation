// Backend audit, 9 Dec 2026 (WABA-015).
//
// The pipeline board returned the latest message of every chat to any signed-in
// member, whatever number the chat was on. Team scoping is enforced in Live
// Chat; the board was a side door to the same messages.
import { describe, it, expect, vi, beforeEach } from "vitest";

const h = vi.hoisted(() => ({ convFilters: [] as [string, unknown][] }));

function chain(rows: unknown[], record = false) {
  const q: Record<string, unknown> = {};
  for (const m of ["select", "not", "order", "limit", "eq"]) q[m] = () => q;
  q.in = (col: string, v: unknown) => { if (record) h.convFilters.push([col, v]); return q; };
  q.then = (ok: (v: unknown) => void) => ok({ data: rows, error: null });
  return q;
}
vi.mock("../supabase", () => ({
  db: () => ({
    from: (t: string) => t === "contacts"
      ? chain([{ id: "k1", phone: "919800000001", name: "A", tags: [], pipeline_stage_id: "s1" }])
      : chain([{ phone: "919800000001", last_message: "secret", last_inbound_at: null }], true),
  }),
}));

const pipeline = await import("../pipeline");

beforeEach(() => { h.convFilters = []; });

describe("board snippets follow team scope", () => {
  it("a member with no numbers gets cards but no snippets", async () => {
    const b = await pipeline.getBoard(500, []);
    expect(b.cards[0].lastMessage).toBeNull();
  });

  it("a member's snippets are read from their numbers only", async () => {
    await pipeline.getBoard(500, ["ch-1"]);
    expect(h.convFilters).toContainEqual(["channel_id", ["ch-1"]]);
  });

  it("an admin (null) is not narrowed", async () => {
    await pipeline.getBoard(500, null);
    expect(h.convFilters.some(([c]) => c === "channel_id")).toBe(false);
  });
});

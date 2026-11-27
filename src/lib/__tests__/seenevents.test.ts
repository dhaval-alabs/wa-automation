// What the simple rule editor offers in its dropdowns: the events this business
// has received and the fields in them. Names and kinds only, never values.
import { describe, it, expect, vi, beforeEach } from "vitest";
import { readFileSync } from "node:fs";

const h = vi.hoisted(() => ({ stored: [] as unknown, writes: 0, fail: false }));
vi.mock("../store", () => ({
  getSetting: async (_k: string, fb: unknown) => h.stored ?? fb,
  setSetting: async (_k: string, v: unknown) => { if (h.fail) throw new Error("db down"); h.writes++; h.stored = v; },
}));

const { fieldKind, mergeSeen, recordSeenEvent, readSeenEvents } = await import("../seenevents");

beforeEach(() => { h.stored = []; h.writes = 0; h.fail = false; });

describe("kinds", () => {
  it("guesses link, date & time, number, yes/no, text", () => {
    expect(["https://zoom.us/w/1", "2026-12-13T14:30:00Z", "2026-12-13", "42", "3.5", "yes", "false", "Asha", "", null].map(fieldKind))
      .toEqual(["link", "datetime", "datetime", "number", "number", "yesno", "yesno", "text", "text", "text"]);
  });
});

describe("merging", () => {
  it("keeps field names and kinds, never values", () => {
    const { next, changed } = mergeSeen([], "mc_verified", { mc_join_url: "https://zoom.us/w/1?tk=x", mc_session_at: "2026-12-13T14:30:00Z", n: "3", ok: "yes", title: "Asha Rao" }, "2026-11-27T10:00:00Z");
    expect(changed).toBe(true);
    expect(next).toEqual([{ key: "mc_verified", lastSeen: "2026-11-27T10:00:00Z", fields: { mc_join_url: "link", mc_session_at: "datetime", n: "number", ok: "yesno", title: "text" } }]);
    expect(JSON.stringify(next)).not.toMatch(/zoom|Asha|2026-12-13/);
  });
  it("no new event or field means no write", () => {
    const a = mergeSeen([], "e", { x: "1" }, "t1").next;
    expect(mergeSeen(a, "e", { x: "2" }, "t2").changed).toBe(false);
    expect(mergeSeen(a, "e", { y: "2" }, "t2").changed).toBe(true);
    expect(mergeSeen(a, "f", {}, "t2").changed).toBe(true);
  });
  it("only top-level names that could be a field, and limits on size", () => {
    const { next } = mergeSeen([], "e", { "a b": 1, ok_1: 1, nested: { x: 1 } }, "t");
    expect(Object.keys(next[0].fields)).toEqual(["ok_1", "nested"]);
    let all = mergeSeen([], "e0", {}, "t").next;
    for (let i = 1; i < 130; i++) all = mergeSeen(all, `e${i}`, {}, "t").next;
    expect(all.length).toBe(100);
    const wide = Object.fromEntries(Array.from({ length: 80 }, (_, i) => [`f${i}`, "x"]));
    expect(Object.keys(mergeSeen([], "w", wide, "t").next[0].fields).length).toBe(60);
  });
});

describe("recording", () => {
  it("writes once for a new shape, not again for the same one", async () => {
    await recordSeenEvent("booked", { slot: "7 PM" });
    await recordSeenEvent("booked", { slot: "8 PM" });
    expect(h.writes).toBe(1);
    expect(await readSeenEvents()).toEqual([expect.objectContaining({ key: "booked", fields: { slot: "text" } })]);
  });
  it("a failing settings write never throws", async () => {
    h.fail = true;
    await expect(recordSeenEvent("other", { a: 1 })).resolves.toBeUndefined();
  });
  it("processEvent records real events, not dry runs, and never waits on it", () => {
    const src = readFileSync(`${process.cwd()}/src/lib/apirules.ts`, "utf8");
    expect(src).toContain("if (!params.dryRun) void recordSeenEvent(params.event.trim(), (params.payload ?? {}) as Record<string, unknown>);");
  });
});

describe("review fix: numbers are not field names", () => {
  it("a payload keyed by phone numbers or ids stores none of them", () => {
    const { next } = mergeSeen([], "bulk", { "919876543210": "x", "12345": "y", order_2024: "z", amount: "1" }, "t");
    expect(Object.keys(next[0].fields)).toEqual(["order_2024", "amount"]);
  });
});

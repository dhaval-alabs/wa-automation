// One broadcast to several batches.
//
// Asked for on 12 Nov: pick more than one batch in Broadcast and send to all
// of them. A person in two of the batches must get the message once, and a
// broadcast SCHEDULED to batches must still know which batches when it fires
// (it used to lose its batch and never send). Numbers are synthetic.
import { describe, it, expect, vi, beforeEach } from "vitest";
import { readFileSync } from "node:fs";

const h = vi.hoisted(() => ({
  batches: {} as Record<string, { phone: string; fullName: string }[]>,
  resolved: [] as string[],
}));

vi.mock("../audience", () => ({
  resolveBatch: async (id: string) => {
    h.resolved.push(id);
    if (!h.batches[id]) throw new Error("Batch not found");
    return h.batches[id];
  },
}));

const store = await import("../store");

beforeEach(() => {
  h.resolved = [];
  h.batches = {
    a: [{ phone: "919000000001", fullName: "One" }, { phone: "919000000002", fullName: "Two" }],
    b: [{ phone: "9000000002", fullName: "Two again" }, { phone: "919000000003", fullName: "Three" }],
    c: [{ phone: "919000000004", fullName: "Four" }],
  };
});

describe("which batches an audience names", () => {
  it("reads the list, still reads the single batch older broadcasts stored, and drops repeats", () => {
    expect(store.audienceBatchIds({ batchIds: ["a", "b"] })).toEqual(["a", "b"]);
    expect(store.audienceBatchIds({ batchId: "a" })).toEqual(["a"]);
    expect(store.audienceBatchIds({ batchId: "a", batchIds: ["a", "b", "b", " "] })).toEqual(["a", "b"]);
    expect(store.audienceBatchIds(null)).toEqual([]);
    expect(store.audienceBatchIds({ batchIds: "a" as unknown as string[] })).toEqual([]);
  });
});

describe("recipients of several batches", () => {
  it("is everyone in any of them, once each, even across country-code spellings", async () => {
    const r = await store.recipientsForAudience({ mode: "batch", batchIds: ["a", "b", "c"] });
    expect(r.map(x => x.phone)).toEqual(["919000000001", "919000000002", "919000000003", "919000000004"]);
    expect(h.resolved).toEqual(["a", "b", "c"]);
  });

  it("one batch works exactly as before", async () => {
    const r = await store.recipientsForAudience({ mode: "batch", batchId: "c" });
    expect(r).toEqual([{ phone: "919000000004", fullName: "Four" }]);
  });

  it("refuses no batch, and more than the limit", async () => {
    await expect(store.recipientsForAudience({ mode: "batch", batchIds: [] })).rejects.toThrow(/missing a batch/);
    const many = Array.from({ length: store.MAX_AUDIENCE_BATCHES + 1 }, (_, i) => `x${i}`);
    await expect(store.recipientsForAudience({ mode: "batch", batchIds: many })).rejects.toThrow(/at most/);
  });
});

describe("wired end to end", () => {
  const read = (p: string) => readFileSync(`${process.cwd()}/src/${p}`, "utf8");

  it("a scheduled broadcast fires with its batches", () => {
    expect(read("lib/campaign.ts")).toMatch(/recipientsForAudience\(\{ mode: aud\.mode, tag: aud\.tag, key: aud\.key, value: aud\.value, batchIds: audienceBatchIds\(aud\) \}\)/);
  });

  it("re-sending a stored campaign uses all of its batches", () => {
    expect(read("lib/broadcast.ts")).toMatch(/batchIds: audienceBatchIds\(aud\)/);
  });

  it("the composer offers a tick-list and sends the list", () => {
    const page = read("app/admin/page.tsx");
    const tab = page.slice(page.indexOf("function BroadcastTab("), page.indexOf("function BroadcastTab(") + 40000);
    expect(tab).toContain('aria-label="Batches to send to"');
    expect(tab).toContain('batchIds: audMode === "batch" ? batchIds : undefined');
    expect(tab).toContain("batchIds=${encodeURIComponent(batchIds.join(\",\"))}");
    expect(tab).not.toMatch(/value=\{batchId\}/);
  });
});

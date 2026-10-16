// What a human confirms must be what runs.
//
// QA found the gate's worst failure here: broadcasts_create PREVIEWED with
// both `tag` and `source`, and the dispatcher destructured only
// `{template, channel_id, tag}`. A proposal filtered by source alone showed
// "audience: 12, source: ppc-whatsapp" and dispatched with
// `audience: {mode: "all"}` — a template to every contact in the account.
//
// Worse than a dropped argument: runBroadcast's audience has no `source`
// mode at all, so that filter could never have been honoured however
// carefully the dispatcher was written. The tool was offering a filter the
// sender cannot express.
//
// Two fixes, because one of them is about this bug and the other is about
// the next one:
//   · broadcasts_create no longer offers `source`
//   · the dispatcher REFUSES any proposal carrying an argument it does not
//     consume, so a filter added to a tool and forgotten in the dispatcher
//     stops the send instead of widening it
import { describe, it, expect } from "vitest";
import { BROADCAST_ARGS, SEGMENT_ARGS, unconsumedArgs } from "../mcp/proposals";

describe("the dispatcher's contract with the tools", () => {
  it("knows every argument broadcasts_create can produce", async () => {
    const { GATED_TOOLS } = await import("../mcp/tools/gated");
    const schema = GATED_TOOLS.find(t => t.name === "broadcasts_create")!.inputSchema as { properties: Record<string, unknown> };
    for (const k of Object.keys(schema.properties)) {
      if (k === "idempotency_key") continue;
      expect(BROADCAST_ARGS, `the tool offers "${k}" and the dispatcher does not consume it`).toContain(k);
    }
  });

  it("knows every argument sequences_enroll_segment can produce", async () => {
    const { GATED_TOOLS } = await import("../mcp/tools/gated");
    const schema = GATED_TOOLS.find(t => t.name === "sequences_enroll_segment")!.inputSchema as { properties: Record<string, unknown> };
    for (const k of Object.keys(schema.properties)) {
      if (k === "idempotency_key") continue;
      expect(SEGMENT_ARGS, `the tool offers "${k}" and the dispatcher does not consume it`).toContain(k);
    }
  });

  it("no longer offers a source filter on a broadcast, because the sender cannot express one", async () => {
    const { GATED_TOOLS } = await import("../mcp/tools/gated");
    const schema = GATED_TOOLS.find(t => t.name === "broadcasts_create")!.inputSchema as { properties: Record<string, unknown> };
    expect(Object.keys(schema.properties)).not.toContain("source");
  });
});

describe("unconsumedArgs", () => {
  it("is empty when the dispatcher understands everything", () => {
    expect(unconsumedArgs({ template: "x", tag: "hot" }, BROADCAST_ARGS)).toEqual([]);
  });

  it("names an argument the dispatcher would silently drop", () => {
    // The actual bug: this is what a source-filtered proposal looked like.
    expect(unconsumedArgs({ template: "x", source: "ppc-whatsapp" }, BROADCAST_ARGS)).toEqual(["source"]);
  });

  it("ignores idempotency_key, which is plumbing", () => {
    expect(unconsumedArgs({ template: "x", idempotency_key: "a" }, BROADCAST_ARGS)).toEqual([]);
  });
});

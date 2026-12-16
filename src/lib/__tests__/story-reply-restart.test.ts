// Instagram story replies start their journey again (16 Dec 2026).
//
// enroll() rightly never restarts a finished journey on its own, but every
// reply to a story is a new thing the person did. Unfixed, a "story reply"
// journey ran once per person ever and later replies got nothing, silently
// (found on the personal SaaS: someone who finished it on 31 Aug got nothing
// for replies on 11 Oct, 22 Nov and 15 Dec). Now a COMPLETED run restarts, at
// most once a day; one part-way through is left alone; a stopped one stays
// stopped; and a refused enrolment no longer swallows the message.
import { describe, it, expect, vi, beforeEach } from "vitest";
import { readFileSync } from "node:fs";

let prior: { status: string; updated_at: string } | null = null;
let upserts: Record<string, unknown>[] = [];
const STEPS = [{ id: "st1", step_index: 0, delay_minutes: 0, action: { type: "text", text: "Thank you 🙏" } }];

function chain(table: string) {
  let otherJourneys = false;
  const rows = () => {
    if (table === "wa_sequence_steps") return STEPS;
    if (table === "wa_sequence_enrollments") return otherJourneys ? [] : (prior ? [prior] : []);
    return [];
  };
  const o: Record<string, unknown> = {
    select: () => o, eq: () => o, order: () => o, limit: () => o, update: () => o,
    neq: () => { otherJourneys = true; return o; },
    upsert: async (row: Record<string, unknown>) => { upserts.push(row); return { data: null, error: null }; },
    single: async () => ({ data: { id: "s1", name: "Story reply", platform: "instagram" }, error: null }),
    maybeSingle: async () => ({ data: { id: "s1", name: "Story reply", platform: "instagram" }, error: null }),
    then: (res: (v: unknown) => unknown) => Promise.resolve({ data: rows(), error: null, count: rows().length }).then(res),
  };
  return o;
}
vi.mock("../supabase", () => ({ db: () => ({ from: (t: string) => chain(t) }) }));
vi.mock("../leadsquared", () => ({ pushWaActivity: async () => undefined }));
vi.mock("../lanes", () => ({ leadLane: async () => "marketing", laneAllows: () => true, isLane: () => false, isAidaStage: () => false }));

import { storyReplyDecision, enrolStoryReply, enroll, STORY_RESTART_AFTER_MS } from "../sequences";

const NOW = Date.parse("2026-12-16T10:00:00Z");
const hoursAgo = (h: number) => new Date(NOW - h * 3600_000).toISOString();
const IGSID = "17841400000000001";

beforeEach(() => { prior = null; upserts = []; });

describe("what a story reply does with an earlier run", () => {
  it("never seen → enrol; completed over a day ago → start again", () => {
    expect(storyReplyDecision(null, NOW)).toBe("enrol");
    expect(storyReplyDecision({ status: "completed", updated_at: "2026-08-31T04:48:07Z" }, NOW)).toBe("restart");
  });
  it("part-way stays put; within a day doesn't send twice; stopped stays stopped", () => {
    expect(storyReplyDecision({ status: "active", updated_at: hoursAgo(500) }, NOW)).toBe("part_way");
    expect(storyReplyDecision({ status: "completed", updated_at: hoursAgo(2) }, NOW)).toBe("too_soon");
    expect(storyReplyDecision({ status: "completed", updated_at: new Date(NOW - STORY_RESTART_AFTER_MS + 60_000).toISOString() }, NOW)).toBe("too_soon");
    expect(storyReplyDecision({ status: "stopped", updated_at: hoursAgo(500) }, NOW)).toBe("stopped");
  });
});

describe("enrolling someone who replied to a story", () => {
  it("someone who finished it months ago gets it again, from the first step", async () => {
    prior = { status: "completed", updated_at: "2026-08-31T04:48:07Z" };
    // The ordinary enrolment refuses them, which was the bug.
    expect((await enroll("s1", { phone: IGSID, platform: "instagram" })).enrolled).toBe(false);
    const r = await enrolStoryReply("s1", { phone: IGSID, conversationId: "conv-1" }, NOW);
    expect(r).toMatchObject({ enrolled: true, decision: "restart" });
    expect(upserts).toHaveLength(1);
    expect(upserts[0]).toMatchObject({ phone: IGSID, current_step: 0, status: "active", platform: "instagram" });
  });
  it("someone part-way through is not reset, and it says why", async () => {
    prior = { status: "active", updated_at: hoursAgo(5) };
    expect(await enrolStoryReply("s1", { phone: IGSID }, NOW)).toMatchObject({ enrolled: false, decision: "part_way", reason: "they are already part-way through this journey" });
    expect(upserts).toHaveLength(0);
  });
  it("a brand-new person is enrolled", async () => {
    expect(await enrolStoryReply("s1", { phone: IGSID }, NOW)).toMatchObject({ enrolled: true, decision: "enrol" });
  });
});

describe("the webhook", () => {
  const hook = readFileSync(`${process.cwd()}/src/app/api/webhooks/instagram/route.ts`, "utf8");
  it("uses the restart rule, and a refused enrolment no longer swallows the message", () => {
    expect(hook).toContain("await enrolStoryReply(seq.id, { phone: senderId, conversationId: conv.id })");
    expect(hook).toContain("if (res?.enrolled) return;");
  });
  it("logs why without the message text", () => {
    expect(hook).toMatch(/tag: "ig_story_reply"[^\n]*decision/);
    expect(hook).not.toMatch(/tag: "ig_story_reply"[^\n]*text\.slice/);
  });
});

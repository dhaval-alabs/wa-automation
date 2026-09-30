// One tap must produce one reply.
//
// A lead taps "Request a callback" on a drip message. Three things in the
// inbound webhook want to answer it:
//
//   1. rnrhandoff, which acknowledges the tap and alerts a counsellor
//   2. the welcome greeting, for a conversation not yet welcomed
//   3. the AI, answering "Request a callback" as if it were a question
//
// Two of those are wrong. A counsellor has been told; two more bots talking
// over that is the failure the hand-off exists to prevent.
//
// They were all held off by one guard — "is this lead mid-journey" — which
// stopped working the moment handleLeadResponse began STOPPING the journey
// earlier in the same function. By the time the guard ran, the enrolment
// was stopped, so it answered false for precisely the person it protects.
// Nothing failed; the lead just got three messages.
//
// Read as source: this is control flow inside one long webhook handler with
// no seam to mock, and what matters is the ORDER of two lines.
import { describe, it, expect } from "vitest";
import { readFileSync } from "fs";
import { join } from "path";

const src = readFileSync(join(process.cwd(), "src/app/api/webhooks/whatsapp/route.ts"), "utf8");

const at = (needle: string) => {
  const i = src.indexOf(needle);
  expect(i, `missing: ${needle}`).toBeGreaterThan(-1);
  return i;
};

describe("the guard is computed from the moment the message arrived", () => {
  it("the hand-off runs BEFORE the guard — which is what broke it", () => {
    expect(at("handleLeadResponse(from, text")).toBeLessThan(at("const handledByDrip"));
  });

  it("so the guard reads the hand-off's result, not just the database", () => {
    // hasActiveEnrollment alone is false by now: the drip was stopped a
    // few hundred lines up.
    expect(src).toContain("handoff.stopped > 0");
    expect(src).toContain("!!handoff.replySent");
  });

  it("it still consults the database, for a lead mid-drip who typed something", () => {
    expect(src).toMatch(/handledByDrip = [\s\S]{0,120}hasActiveEnrollment\(from\)/);
  });

  it("nothing reads the old name any more", () => {
    // A stale `inSequence` left behind would be a second, wrong answer to
    // the same question.
    expect(src).not.toContain("inSequence");
  });
});

describe("what the guard suppresses", () => {
  it("the AI does not answer a tap the hand-off already answered", () => {
    expect(src).toContain("!sequenceTriggered && !handledByDrip");
  });

  it("the welcome greeting does not stack on top of it either", () => {
    expect(src).toContain("!conv.welcomed && !handledByDrip");
  });

  it("both guards use the same value, so they cannot disagree", () => {
    const uses = src.match(/!handledByDrip/g) ?? [];
    expect(uses.length).toBe(2);
  });
});

describe("what it must NOT suppress", () => {
  it("a plain question from someone with no drip still reaches the AI", () => {
    // handoff.stopped is 0 and replySent is "" for an unmatched message on
    // a lead with no enrolment, so handledByDrip is false and the AI runs.
    // Pinned as the shape of the expression rather than by execution: all
    // three terms must be falsy for it to be false.
    expect(src).toMatch(/handoff\.stopped > 0 \|\| !!handoff\.replySent\s*\n?\s*\|\| await hasActiveEnrollment/);
  });

  it("a chatbot flow still takes precedence over everything", () => {
    expect(src).toContain("!flowHandled");
  });
});

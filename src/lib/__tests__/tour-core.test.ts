// The two decisions the tour makes before it draws anything.
//
// Both are pure on purpose. "Has this person seen it?" and "how fast do the
// letters appear?" are the parts that can be wrong in ways nobody notices —
// a tour that re-runs every login, or one that reveals a long paragraph one
// letter at a time for nine seconds — and neither needs a browser to test.
import { describe, it, expect } from "vitest";
import {
  tourKey, shouldAutoStart, typingPlan, TOUR_VERSION, MAX_TYPING_MS,
} from "../tour/core";

describe("which tour flag belongs to whom", () => {
  it("is scoped to the person AND the business", () => {
    // One browser, two logins: an agency owner who signs into two accounts
    // must see it once per account, not once ever.
    expect(tourKey("a@x.test", "t-1")).not.toBe(tourKey("a@x.test", "t-2"));
    expect(tourKey("a@x.test", "t-1")).not.toBe(tourKey("b@x.test", "t-1"));
  });

  it("carries a version, so a rewritten tour can be shown again", () => {
    expect(tourKey("a@x.test", "t-1")).toContain(String(TOUR_VERSION));
  });

  it("is stable for the same person and business", () => {
    expect(tourKey("a@x.test", "t-1")).toBe(tourKey("a@x.test", "t-1"));
  });

  it("does not put a raw email in browser storage", () => {
    // The key is readable by anything on the origin, and a support screen
    // share puts it on a projector.
    expect(tourKey("priyesh@scaletrix.ai", "t-1")).not.toContain("priyesh@scaletrix.ai");
  });
});

describe("whether to start on its own", () => {
  const ready = { seen: false, storageWorks: true, impersonating: false, uiReady: true };

  it("starts for a first-time visitor", () => {
    expect(shouldAutoStart(ready)).toBe(true);
  });

  it("does not start again once it has been shown", () => {
    expect(shouldAutoStart({ ...ready, seen: true })).toBe(false);
  });

  it("waits until the UI is ready", () => {
    // Highlighting a control that has not rendered puts the popup in a
    // corner pointing at nothing.
    expect(shouldAutoStart({ ...ready, uiReady: false })).toBe(false);
  });

  it("does NOT spend a customer's first visit during impersonation", () => {
    // Support opens an account to look at a problem. The customer should
    // still get their own first run.
    expect(shouldAutoStart({ ...ready, impersonating: true })).toBe(false);
  });

  it("stays quiet when storage is blocked, rather than running every load", () => {
    // Private windows and locked-down browsers. Without a flag we cannot
    // remember, and a tour on every page load is worse than none.
    expect(shouldAutoStart({ ...ready, storageWorks: false })).toBe(false);
  });
});

describe("how the description types itself", () => {
  it("never runs longer than the cap, however long the text", () => {
    const plan = typingPlan("x".repeat(4000));
    expect(plan.steps * plan.intervalMs).toBeLessThanOrEqual(MAX_TYPING_MS);
  });

  it("still feels like typing for a short line", () => {
    const plan = typingPlan("Send your first broadcast.");
    expect(plan.steps).toBeGreaterThan(1);
    expect(plan.intervalMs).toBeGreaterThan(0);
  });

  it("reveals whole characters, never half a surrogate pair", () => {
    // Slicing by code unit splits an emoji into two invalid halves, which
    // render as a replacement glyph mid-animation.
    const text = "Done 🎉 नमस्ते";
    const plan = typingPlan(text);
    for (let i = 0; i <= plan.steps; i++) {
      const shown = plan.sliceAt(i);
      expect(shown, `step ${i}`).not.toMatch(/[\uD800-\uDBFF]$/);
      expect(text.startsWith(shown), `step ${i} is a prefix`).toBe(true);
    }
  });

  it("ends on the complete text", () => {
    const text = "Everyone who has ever messaged you 👋";
    expect(typingPlan(text).sliceAt(typingPlan(text).steps)).toBe(text);
  });

  it("asks for no animation at all when motion is reduced", () => {
    const plan = typingPlan("anything", { reducedMotion: true });
    expect(plan.steps).toBe(0);
    expect(plan.sliceAt(0)).toBe("anything");
  });

  it("handles empty text without dividing by zero", () => {
    const plan = typingPlan("");
    expect(plan.steps).toBe(0);
    expect(plan.sliceAt(0)).toBe("");
  });
});

// The RNR journey as the brief states it.
//
// The numbers and labels below are copied from the brief (RNR
// WhatsApp Follow-Up, 29 September 2026, sections 2 and 4), not read back
// out of rnrseed.ts, so a change to the schedule that nobody agreed to fails
// here rather than shipping.
import { describe, it, expect } from "vitest";
import {
  rnrSteps, buildSteps, validateButtons, templateDrafts, rnrSequenceSettings,
  MASTERCLASS_TAG, ONLINE_ONLY_COURSES, MAX_BUTTON_CHARS,
} from "@/lib/rnrseed";
import { matchTap } from "@/lib/rnrtaps";

const base = { channelId: "ch-ppc-sm" };

describe("the schedule matches the brief", () => {
  it("is seven messages when the eligible programmes are known", () => {
    const s = rnrSteps({ ...base, eligibleProgrammes: ["Data Science"] });
    expect(s.map(x => x.day)).toEqual([1, 2, 5, 10, 15, 21, 28]);
  });

  it("omits R+10 entirely when nobody has said which programmes carry the terms", () => {
    // The step states 90%+ placement, ₹6L minimum CTC and a 50% refund as
    // fact. With no audience for it, the honest options are "send to nobody"
    // and "do not create the step" — never "send to everyone".
    const s = rnrSteps(base);
    expect(s.map(x => x.day)).toEqual([1, 2, 5, 15, 21, 28]);
    expect(s.find(x => x.key === "results")).toBeUndefined();
  });

  it("converts absolute days into waits between steps", () => {
    const s = buildSteps(rnrSteps({ ...base, eligibleProgrammes: ["Data Science"] }));
    const days = s.map(x => x.delayMinutes / (24 * 60));
    expect(days).toEqual([1, 1, 3, 5, 5, 6, 7]);      // 1,2,5,10,15,21,28
    expect(days.reduce((a, b) => a + b, 0)).toBe(28);
  });

  it("the first step waits a day — the drip starts the day AFTER the marking", () => {
    const s = buildSteps(rnrSteps(base));
    expect(s[0].delayMinutes).toBe(24 * 60);
  });
});

describe("every button routes somewhere", () => {
  it("each label in the journey is one the router knows", () => {
    // A template quick-reply comes back as its own text. A label that is not
    // in RNR_TAPS does nothing at all: the drip keeps running and no error
    // is raised anywhere.
    for (const step of rnrSteps({ ...base, eligibleProgrammes: ["Data Science"] })) {
      for (const b of step.buttons) {
        expect(matchTap(b), `${step.templateName}: "${b}" routes to nothing`).not.toBeNull();
      }
    }
  });

  it("validateButtons finds nothing wrong with the real journey", () => {
    expect(validateButtons(rnrSteps({ ...base, eligibleProgrammes: ["Data Science"] }))).toEqual([]);
  });

  it("validateButtons catches a label the router does not know", () => {
    const s = rnrSteps(base);
    s[0].buttons = ["Ring me immediately"];
    expect(validateButtons(s)[0]).toMatch(/route to nothing/);
  });

  it("validateButtons catches a label too long to survive intact", () => {
    // The brief's own "Check back in 2 weeks" is 21 characters. Meta
    // truncates rather than rejects, so the template would approve, send,
    // and come back as something that matches nothing.
    const s = rnrSteps(base);
    s[0].buttons = ["Check back in 2 weeks"];
    expect("Check back in 2 weeks".length).toBe(21);
    expect(validateButtons(s).some(p => /characters/.test(p))).toBe(true);
  });

  it("no label in the journey is over the limit", () => {
    for (const step of rnrSteps({ ...base, eligibleProgrammes: ["x"] })) {
      for (const b of step.buttons) expect(b.length).toBeLessThanOrEqual(MAX_BUTTON_CHARS);
    }
  });
});

describe("who each step is for", () => {
  it("R+5 skips leads already registered for a masterclass", () => {
    const r5 = rnrSteps(base).find(s => s.key === "masterclass");
    expect(r5?.audience).toEqual({ lacksTag: [MASTERCLASS_TAG] });
  });

  it("R+10 is restricted to the programmes that were named", () => {
    const r10 = rnrSteps({ ...base, eligibleProgrammes: ["Data Science", "Data Analytics"] })
      .find(s => s.key === "results");
    expect(r10?.audience?.attrIn?.course).toEqual(["Data Science", "Data Analytics"]);
  });

  it("R+15 is centre cities only, and never the online-only courses", () => {
    const r15 = rnrSteps(base).find(s => s.key === "centre");
    expect(r15?.audience?.attrNotIn?.course).toEqual([...ONLINE_ONLY_COURSES]);
    expect(r15?.audience?.attrIn?.city).toContain("Bangalore");
    expect(r15?.audience?.attrIn?.city).toContain("Noida");
  });

  it("uses the CRM's own attribute names when they are given", () => {
    // `course` and `city` are our guesses at LeadSquared's schema names. The
    // real ones are mx_ prefixed and nobody has confirmed them.
    const s = rnrSteps({ ...base, courseAttr: "mx_Course", cityAttr: "mx_City", eligibleProgrammes: ["Data Science"] });
    expect(s.find(x => x.key === "results")?.audience?.attrIn?.mx_Course).toBeTruthy();
    expect(s.find(x => x.key === "centre")?.audience?.attrIn?.mx_City).toBeTruthy();
  });

  it("the four steps for everybody carry no rule at all", () => {
    const everyone = rnrSteps(base).filter(s => ["about", "course", "batch", "keep_or_close"].includes(s.key));
    expect(everyone).toHaveLength(4);
    for (const s of everyone) expect(s.audience).toBeNull();
  });
});

describe("the template drafts", () => {
  const drafts = templateDrafts(rnrSteps({ ...base, eligibleProgrammes: ["Data Science"] }));

  it("gives Meta an example for every variable in the body", () => {
    // Meta rejects a template whose body has {{n}} and no example for it,
    // and the rejection arrives days later by email.
    for (const d of drafts) {
      const vars = new Set((d.bodyText.match(/\{\{(\d+)\}\}/g) ?? []));
      expect(d.exampleValues?.length ?? 0, `${d.name} has ${vars.size} variables`).toBe(vars.size);
    }
  });

  it("numbers the variables from 1 with no gaps", () => {
    for (const d of drafts) {
      const nums = [...d.bodyText.matchAll(/\{\{(\d+)\}\}/g)].map(m => Number(m[1]));
      expect(nums).toEqual(nums.map((_, i) => i + 1));
    }
  });

  it("every step is MARKETING — none of this is a utility notification", () => {
    for (const d of drafts) expect(d.category).toBe("MARKETING");
  });

  it("carries the buttons through as quick replies", () => {
    expect(drafts[0].buttons?.every(b => b.type === "QUICK_REPLY")).toBe(true);
  });

  it("names them predictably, so the approved template and the step agree", () => {
    expect(drafts.map(d => d.name)).toEqual([
      "rnr_r1_about", "rnr_r2_course", "rnr_r5_masterclass",
      "rnr_r10_results", "rnr_r15_centre", "rnr_r21_batch", "rnr_r28_keep_or_close",
    ]);
  });
});

describe("the sequence's own settings", () => {
  const s = rnrSequenceSettings(base);

  it("sends between 10 and 8, as the brief says", () => {
    expect(s.sendStartHour).toBe(10);
    expect(s.sendEndHour).toBe(20);
  });

  it("stops the moment the lead replies", () => {
    expect(s.stopOnReply).toBe(true);
  });

  it("sends at most one message a day", () => {
    expect(s.maxPerDay).toBe(1);
  });

  it("does not start on a lead who wrote to us in the last three days", () => {
    // The two days of call attempts, plus the day the stage changes.
    expect(s.skipIfRecentReplyDays).toBe(3);
  });

  it("is pinned to the number it was given, not left to the env default", () => {
    // sequences.ts falls back to the env number when channelId is null, so
    // an unpinned journey sends from whatever that happens to be.
    expect(s.channelId).toBe("ch-ppc-sm");
  });

  it("is a sales journey", () => {
    expect(s.team).toBe("sales");
  });
});

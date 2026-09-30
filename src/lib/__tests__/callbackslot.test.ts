// "Call me this evening" must mean this evening.
//
// Every one of these buttons used to produce the same task, due in thirty
// minutes. The tests below are written from the LEAD's expectation — what the
// button promised — rather than from the arithmetic, so a change to the
// arithmetic that breaks the promise fails here.
//
// All dates are constructed with the local-time Date constructor because
// every rule in this module is about local hours, the same reckoning
// seqwindow.ts uses. October 2026: the 1st is a Thursday, the 3rd a Saturday.
import { describe, it, expect } from "vitest";
import {
  callbackAt, callNowAt, snoozeUntil, clampToCallHours, minutesUntil,
  DEFAULT_CALL_HOURS, CALL_NOW_MINUTES, DEFAULT_CALLBACK_MINUTES,
} from "@/lib/callbackslot";

const at = (day: number, h: number, m = 0) => new Date(2026, 9, day, h, m, 0, 0);
const hhmm = (d: Date) => `${d.getDate()} ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;

describe("clampToCallHours", () => {
  it("leaves a time inside the window exactly where it is", () => {
    expect(hhmm(clampToCallHours(at(1, 14, 37)))).toBe("1 14:37");
  });

  it("pulls an early-morning time forward to opening", () => {
    expect(hhmm(clampToCallHours(at(1, 6, 15)))).toBe("1 10:00");
  });

  it("pushes a late-night time to tomorrow's opening", () => {
    // The failure this exists to stop: a tap at 22:40 scheduling a 22:55 call.
    expect(hhmm(clampToCallHours(at(1, 22, 40)))).toBe("2 10:00");
  });

  it("the close is exclusive — 20:00 is already tomorrow", () => {
    expect(hhmm(clampToCallHours(at(1, 20, 0)))).toBe("2 10:00");
    expect(hhmm(clampToCallHours(at(1, 19, 59)))).toBe("1 19:59");
  });

  it("rolls over a month end", () => {
    expect(hhmm(clampToCallHours(new Date(2026, 9, 31, 23, 0)))).toBe("1 10:00");
  });
});

describe("'call me now' — the brief promises fifteen minutes", () => {
  it("is fifteen minutes away, not thirty", () => {
    const now = at(1, 11, 0);
    expect(minutesUntil(callNowAt(now), now)).toBe(CALL_NOW_MINUTES);
    expect(CALL_NOW_MINUTES).toBe(15);
  });

  it("does not schedule a call for the middle of the night", () => {
    expect(hhmm(callNowAt(at(1, 23, 50)))).toBe("2 10:00");
  });
});

describe("'call me this evening'", () => {
  it("means 18:00 today when the lead taps in the morning", () => {
    expect(hhmm(callbackAt("this evening", at(1, 11, 0)))).toBe("1 18:00");
  });

  it("means tomorrow evening when they tap after 18:00", () => {
    // Not thirty minutes ago, and not tonight at 19:05 either — they asked
    // for "this evening" and this evening has gone.
    expect(hhmm(callbackAt("this evening", at(1, 19, 5)))).toBe("2 18:00");
  });

  it("at exactly 18:00 the evening has begun, so it is tomorrow", () => {
    expect(hhmm(callbackAt("this evening", at(1, 18, 0)))).toBe("2 18:00");
  });

  it("an early-hours tap still means tonight, not this morning", () => {
    expect(hhmm(callbackAt("this evening", at(1, 2, 0)))).toBe("1 18:00");
  });
});

describe("'call me tomorrow'", () => {
  it("is tomorrow mid-morning, whatever time they tapped", () => {
    expect(hhmm(callbackAt("tomorrow", at(1, 11, 0)))).toBe("2 11:00");
    expect(hhmm(callbackAt("tomorrow", at(1, 23, 30)))).toBe("2 11:00");
  });

  it("is never today", () => {
    for (let h = 0; h < 24; h++) {
      expect(callbackAt("tomorrow", at(1, h)).getDate()).toBe(2);
    }
  });
});

describe("'call me this weekend'", () => {
  it("from a Thursday, means the coming Saturday", () => {
    expect(hhmm(callbackAt("this weekend", at(1, 11, 0)))).toBe("3 11:00");   // Thu 1 → Sat 3
  });

  it("from a Saturday morning, means today", () => {
    expect(hhmm(callbackAt("this weekend", at(3, 9, 0)))).toBe("3 11:00");
  });

  it("from a Saturday afternoon, still means today — not next week", () => {
    // 11:00 has passed, so it keeps the current moment rather than waiting
    // seven days for a slot the lead meant as "now-ish".
    expect(hhmm(callbackAt("this weekend", at(3, 14, 30)))).toBe("3 14:30");
  });

  it("from a Saturday night, rolls to the NEXT Saturday", () => {
    // Sunday would arguably do, but "this weekend" said at 23:00 on Saturday
    // is a lead who is not expecting a call in nine hours' time.
    expect(hhmm(callbackAt("this weekend", at(3, 23, 0)))).toBe("10 11:00");
  });

  it("from a Sunday, means today while there is calling time left", () => {
    expect(hhmm(callbackAt("this weekend", at(4, 10, 30)))).toBe("4 11:00");
  });
});

describe("an unnamed time", () => {
  it("'later' with no slot is the default callback delay", () => {
    const now = at(1, 11, 0);
    expect(minutesUntil(callbackAt("unspecified", now), now)).toBe(DEFAULT_CALLBACK_MINUTES);
  });

  it("an unrecognised slot does not throw or vanish — it becomes a prompt callback", () => {
    const now = at(1, 11, 0);
    expect(minutesUntil(callbackAt("next Tuesday-ish", now), now)).toBe(DEFAULT_CALLBACK_MINUTES);
    expect(minutesUntil(callbackAt(null, now), now)).toBe(DEFAULT_CALLBACK_MINUTES);
  });

  it("is still clamped into calling hours", () => {
    expect(hhmm(callbackAt("unspecified", at(1, 23, 45)))).toBe("2 10:00");
  });
});

describe("snooze", () => {
  it("two weeks lands on the right day, mid-morning", () => {
    expect(hhmm(snoozeUntil(14, at(1, 19, 42)))).toBe("15 11:00");
  });

  it("aims at a day, not at the minute they tapped", () => {
    expect(hhmm(snoozeUntil(14, at(1, 9, 3)))).toBe("15 11:00");
  });

  it("never lands in the past, whatever it is given", () => {
    const now = at(1, 11, 0);
    for (const d of [0, -5, 0.4]) expect(snoozeUntil(d, now).getTime()).toBeGreaterThan(now.getTime());
  });
});

describe("the hours are a setting, not a constant", () => {
  it("a narrower window moves the clamp with it", () => {
    const narrow = { startHour: 11, endHour: 17 };
    expect(hhmm(clampToCallHours(at(1, 10, 0), narrow))).toBe("1 11:00");
    expect(hhmm(clampToCallHours(at(1, 17, 30), narrow))).toBe("2 11:00");
  });

  it("'this evening' collapses to the next opening when evening is outside calling hours", () => {
    // Sales' proposed 11–5 has no evening in it. The lead still gets a call;
    // they do not get one at 18:00 from a team that finished at five.
    expect(hhmm(callbackAt("this evening", at(1, 11, 0), { startHour: 11, endHour: 17 }))).toBe("2 11:00");
  });

  it("the default window is the brief's 10 to 8", () => {
    expect(DEFAULT_CALL_HOURS).toEqual({ startHour: 10, endHour: 20 });
  });
});

describe("minutesUntil", () => {
  it("never returns a negative — a task due in the past is due now", () => {
    expect(minutesUntil(at(1, 10, 0), at(1, 12, 0))).toBe(0);
  });
});

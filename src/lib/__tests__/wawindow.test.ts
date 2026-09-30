// Whose 24-hour window is open.
//
// Two failures are possible here and they are not symmetric:
//
//   too strict  — Live Chat refuses a reply the counsellor is allowed to
//                 send. Every conversation that predates 0057 has untagged
//                 inbounds, so a careless version of this breaks the inbox.
//
//   too loose   — the reply is attempted from a number with no open window
//                 and Meta refuses it with an error that explains nothing.
//
// The rule is therefore: refuse ONLY on positive evidence that the window
// belongs to a different number. Every incomplete case permits.
import { describe, it, expect } from "vitest";
import { windowVerdict, withinWindow, WINDOW_MS } from "@/lib/wawindow";

const ev = (o: Partial<{ openChannelIds: string[]; untaggedInWindow: number; conversationOpen: boolean }> = {}) => ({
  openChannelIds: [], untaggedInWindow: 0, conversationOpen: false, ...o,
});

describe("nothing has arrived", () => {
  it("refuses, with the plain wording", () => {
    const v = windowVerdict("ch-owner", ev());
    expect(v.allowed).toBe(false);
    expect(v.openElsewhere).toEqual([]);
    expect(v.reason).toMatch(/24-hour window/);
  });

  it("refuses even with no owning number — nothing is open for anybody", () => {
    expect(windowVerdict(null, ev()).allowed).toBe(false);
  });
});

describe("the window is open on the number we would send from", () => {
  it("allows it", () => {
    expect(windowVerdict("ch-owner", ev({ openChannelIds: ["ch-owner"] })).allowed).toBe(true);
  });

  it("allows it when several numbers are open and ours is one of them", () => {
    expect(windowVerdict("ch-owner", ev({ openChannelIds: ["ch-ppc", "ch-owner"] })).allowed).toBe(true);
  });
});

describe("the RNR case — open, but on a different number", () => {
  // The lead replies to the central number; the chat is owned by the
  // counsellor's line. This is the normal path under the agreed plan, not an
  // edge case.
  it("refuses, rather than letting Meta refuse it later", () => {
    const v = windowVerdict("ch-counsellor", ev({ openChannelIds: ["ch-ppc"] }));
    expect(v.allowed).toBe(false);
  });

  it("names the number that IS open, so the counsellor can act on it", () => {
    const v = windowVerdict("ch-counsellor", ev({ openChannelIds: ["ch-ppc"] }));
    expect(v.openElsewhere).toEqual(["ch-ppc"]);
    expect(v.reason).toMatch(/different number/);
  });

  it("does not use the generic 'they must message again' wording", () => {
    // They just did message. Telling a counsellor to wait for a reply that
    // already arrived is what makes this read as a bug.
    const v = windowVerdict("ch-counsellor", ev({ openChannelIds: ["ch-ppc"] }));
    expect(v.reason).not.toMatch(/must message again/);
  });
});

describe("incomplete evidence permits", () => {
  it("an untagged inbound allows the send — we cannot say whose window it is", () => {
    // Every conversation from before 0057 looks like this. Refusing here
    // would break the inbox for all of them.
    expect(windowVerdict("ch-owner", ev({ untaggedInWindow: 3 })).allowed).toBe(true);
  });

  it("the conversation's own timestamp alone allows it", () => {
    // last_inbound_at is set but no message row is inside the window — a
    // swallowed duplicate, or an insert that failed. Keep the old answer.
    expect(windowVerdict("ch-owner", ev({ conversationOpen: true })).allowed).toBe(true);
  });

  it("a chat with no owning number keeps the conversation-wide answer", () => {
    // Env-era conversations belong to no row in wa_channels. There is
    // nothing to compare against.
    expect(windowVerdict(null, ev({ openChannelIds: ["ch-ppc"] })).allowed).toBe(true);
    expect(windowVerdict("", ev({ untaggedInWindow: 1 })).allowed).toBe(true);
  });

  it("but a POSITIVE attribution to another number still refuses, even with untagged rows beside it", () => {
    // The untagged row is not evidence FOR our number; the tagged one is
    // evidence for a different one. Otherwise a single legacy row would
    // switch the whole check off.
    const v = windowVerdict("ch-counsellor", ev({ openChannelIds: ["ch-ppc"], untaggedInWindow: 2 }));
    expect(v.allowed).toBe(false);
  });

  it("ignores empty strings in the channel list rather than matching on them", () => {
    // Both the verdict AND the wording matter. An unfiltered list is still
    // refused, but it is refused with "they replied on a different number"
    // and a list of empty strings — telling the counsellor to go and find a
    // number that does not exist.
    const v = windowVerdict("ch-owner", ev({ openChannelIds: ["", ""] }));
    expect(v.allowed).toBe(false);
    expect(v.openElsewhere).toEqual([]);
    expect(v.reason).toMatch(/must message again/);
  });
});

describe("withinWindow", () => {
  const now = Date.parse("2026-09-30T12:00:00Z");

  it("is open one second inside the window", () => {
    expect(withinWindow(new Date(now - WINDOW_MS + 1000).toISOString(), now)).toBe(true);
  });

  it("is closed one second outside it", () => {
    expect(withinWindow(new Date(now - WINDOW_MS - 1000).toISOString(), now)).toBe(false);
  });

  it("treats exactly 24 hours as still open", () => {
    expect(withinWindow(new Date(now - WINDOW_MS).toISOString(), now)).toBe(true);
  });

  it("a missing or unparseable timestamp is closed, never open", () => {
    expect(withinWindow(null, now)).toBe(false);
    expect(withinWindow("", now)).toBe(false);
    expect(withinWindow("not a date", now)).toBe(false);
  });
});

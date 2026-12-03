// The RNR log field holds only what the student sends (decided 3 Dec).
//
// mx_RNR_DRIP_LOGS was built as a two-sided log: every drip message we sent
// went in as "02Oct 10:00 → about us", the student's answers as "← …". Sales
// reads the field for the student's answer, and saw template names instead
// ("about us"); an earlier fix only changed how long a reply may be, so it
// didn't take. Now: only the student's own words, one message per line, in the
// order they sent them, appended and never replaced; blank until they reply.
// And a second message days later is kept too, not only the one that stopped
// the drip.
import { describe, it, expect, vi, beforeEach } from "vitest";
import { readFileSync } from "node:fs";

const read = (p: string) => readFileSync(`${process.cwd()}/${p}`, "utf8");

describe("the field, line by line", async () => {
  const { replyLine, appendDripLine, repliesOnly } = await import("../driplog");
  const at = new Date("2026-12-03T05:30:00Z");
  it("a reply is exactly what they sent, tidied of extra spaces", () => {
    expect(replyLine(at, "  Yes,\n call me   after 5 ")).toBe("Yes, call me after 5");
  });
  it("replies append in order, the oldest first", () => {
    const a = appendDripLine("", replyLine(at, "Yes, call me now"), 1000);
    expect(appendDripLine(a, replyLine(at, "after 5 pm please"), 1000)).toBe("Yes, call me now\nafter 5 pm please");
  });
  it("an old two-sided log keeps only the student's words", () => {
    const old = ["…", "01Oct 10:00 → about us", "01Oct 11:00 ← Request a callback", "02Oct 09:00 → centre visit", "02Oct 10:00 ← call me at 5"].join("\n");
    expect(repliesOnly(old)).toBe("Request a callback\ncall me at 5");
    expect(repliesOnly("01Oct 10:00 → about us\n02Oct 10:00 → centre visit")).toBe("");
    expect(repliesOnly("Yes, call me now\nafter 5 pm please")).toBe("Yes, call me now\nafter 5 pm please");
    expect(repliesOnly("")).toBe("");
  });
});

describe("wiring", () => {
  it("a drip send is never written into the field", () => {
    expect(read("src/lib/sequences.ts")).not.toContain("recordDripEvent(");
  });
  it("an old log is cleaned the first time a reply is added to it", () => {
    expect(read("src/lib/driplog.ts")).toContain("const next = appendDripLine(repliesOnly(contact?.attributes?.[DRIP_LOG_ATTR] ?? \"\"), line);");
  });
});

// A later message from someone the drip was talking to is still part of it.
const h = vi.hoisted(() => ({ stopped: 0, logged: [] as string[], recentDrip: false }));
vi.mock("../sequences", () => ({ stopAllEnrollments: async () => h.stopped, hadDripWithin: async () => h.recentDrip }));
vi.mock("../driplog", async (orig) => ({
  ...(await orig<typeof import("../driplog")>()),
  recordDripEvent: async (_p: string, line: string) => { h.logged.push(line); return true; },
}));
vi.mock("../store", () => ({
  addOptout: async () => undefined,
  getContactByPhoneLoose: async () => ({ phone: "918368872108", name: "A", attributes: {} }),
}));
vi.mock("../leadsquared", () => ({ ensureLead: async () => "lead-1", createLeadTask: async () => true, setLeadField: async () => true, pushWaActivity: async () => undefined }));
vi.mock("../whatsapp", () => ({ sendText: async () => ({ id: "m1" }), sendButtons: async () => ({ id: "m1" }) }));
vi.mock("../rnrreplies", () => ({ replyForTap: () => null }));

describe("later replies", () => {
  beforeEach(() => { h.stopped = 0; h.logged = []; h.recentDrip = false; });
  it("a second message after the drip stopped is still logged", async () => {
    const { handleLeadResponse } = await import("../rnrhandoff");
    h.recentDrip = true;
    await handleLeadResponse("918368872108", "after 5 pm please");
    expect(h.logged).toEqual(["after 5 pm please"]);
  });
  it("someone no drip has talked to lately stays out", async () => {
    const { handleLeadResponse } = await import("../rnrhandoff");
    await handleLeadResponse("918368872108", "Hi, what courses do you have?");
    expect(h.logged).toEqual([]);
  });
});

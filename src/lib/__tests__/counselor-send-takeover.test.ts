// A counsellor's own-phone message moves the chat to their number (3 Dec).
//
// LeadSquared hands a Masterclass lead to a counsellor, who messages the student
// from their own WhatsApp (a coexistence line). That message reached Mindbird
// as an echo and was filed in the student's chat, but the chat stayed owned by
// the Masterclass number: Live Chat listed it under Masterclass, and a reply
// from the portal went out from the Masterclass number, not the counsellor's.
// Only a message FROM the student to the counsellor's line moved it.
//
// Now the counsellor writing first moves it too, but only off a SHARED line
// (Masterclass, PPC SM, Organic). A chat already on another counsellor's line
// stays put, so two counsellors can't pull a student back and forth.
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { counselorSendTakesOver } from "../store";

const read = (p: string) => readFileSync(`${process.cwd()}/${p}`, "utf8");
const shared = { id: "mc", mode: "broadcast" };
const pooja = { id: "pooja", mode: "manual" };
const divesh = { id: "divesh", mode: "manual" };

describe("who owns the chat after a counsellor writes from their own phone", () => {
  it("a chat on a shared line moves to the counsellor who wrote", () => {
    expect(counselorSendTakesOver({ channelId: "mc", platform: "whatsapp" }, shared, pooja)).toBe(true);
    expect(counselorSendTakesOver({ channelId: "organic", platform: "whatsapp" }, { id: "organic", mode: "full" }, pooja)).toBe(true);
  });
  it("a chat already on another counsellor's line stays", () => {
    expect(counselorSendTakesOver({ channelId: "divesh", platform: "whatsapp" }, divesh, pooja)).toBe(false);
  });
  it("nothing to do when they already own it, or the sender is a shared line", () => {
    expect(counselorSendTakesOver({ channelId: "pooja", platform: "whatsapp" }, pooja, pooja)).toBe(false);
    expect(counselorSendTakesOver({ channelId: "mc", platform: "whatsapp" }, shared, { id: "organic", mode: "full" })).toBe(false);
  });
  it("a chat with no owner yet, or not on WhatsApp, is left to the normal rules", () => {
    expect(counselorSendTakesOver({ channelId: null, platform: "whatsapp" }, null, pooja)).toBe(false);
    expect(counselorSendTakesOver({ channelId: "mc", platform: "instagram" }, shared, pooja)).toBe(false);
  });
});

describe("wiring", () => {
  it("the echo of a counsellor's own-phone message applies it", () => {
    expect(read("src/app/api/webhooks/whatsapp/route.ts")).toContain("await autoHandoverOnCounselorSend(conv, channel);");
  });
});

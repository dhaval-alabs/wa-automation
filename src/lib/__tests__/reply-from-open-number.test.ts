// "Reply from <Organic> instead".
//
// The chat is owned by a counsellor's number, but the lead wrote to a central
// number (Organic). Meta's 24-hour window is per number, so the owner's number
// can't send free-form — the one the lead wrote to can. The agent may send THIS
// message from the open number without moving the lead. The number they ask for
// is checked against this chat's own inbound messages: a number the lead has
// not written to in 24 hours is refused, never trusted from the request.
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { chooseReplyNumber } from "../wawindow";

const OWNER = "ch-pooja-rawat-2";
const ORGANIC = "ch-organic";
const OTHER = "ch-ppc-sm";
const ev = (open: string[], extra: Partial<{ untaggedInWindow: number; conversationOpen: boolean }> = {}) =>
  ({ openChannelIds: open, untaggedInWindow: 0, conversationOpen: open.length > 0, ...extra });

describe("which number a Live Chat reply goes from", () => {
  it("no choice made: the chat's own number, as before", () => {
    expect(chooseReplyNumber(OWNER, null, ev([OWNER]))).toEqual({ ok: true, channelId: OWNER });
  });

  it("no choice made and the lead wrote elsewhere: refused, naming the open number", () => {
    const r = chooseReplyNumber(OWNER, undefined, ev([ORGANIC]));
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.verdict.openElsewhere).toEqual([ORGANIC]);
  });

  it("choosing the number the lead wrote to sends from it", () => {
    expect(chooseReplyNumber(OWNER, ORGANIC, ev([ORGANIC]))).toEqual({ ok: true, channelId: ORGANIC });
  });

  it("choosing a number the lead has NOT written to is refused", () => {
    const r = chooseReplyNumber(OWNER, OTHER, ev([ORGANIC]));
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.verdict.reason).toMatch(/no open 24-hour window/i);
      expect(r.verdict.openElsewhere).toEqual([ORGANIC]);
    }
  });

  it("a chosen number is never allowed on weak evidence (untagged inbounds / conversation-wide timestamp)", () => {
    const r = chooseReplyNumber(OWNER, OTHER, ev([], { untaggedInWindow: 3, conversationOpen: true }));
    expect(r.ok).toBe(false);
  });

  it("choosing the chat's own number is the ordinary check", () => {
    expect(chooseReplyNumber(OWNER, OWNER, ev([OWNER]))).toEqual({ ok: true, channelId: OWNER });
    expect(chooseReplyNumber(OWNER, OWNER, ev([ORGANIC])).ok).toBe(false);
  });
});

describe("wiring", () => {
  const route = readFileSync("src/app/api/admin/conversations/[id]/route.ts", "utf8");
  const page = readFileSync("src/app/admin/page.tsx", "utf8");

  it("the reply and media actions accept fromChannelId and decide it on the server", () => {
    expect(route).toMatch(/fromChannelId\?: string/);
    expect(route).toMatch(/chooseReplyNumber\(/);
    // A chosen number that no longer exists must not fall back to the env number.
    expect(route).toMatch(/That number is no longer connected/);
  });

  it("the message is logged under the number it really went from, and the lead is not moved", () => {
    expect(route).toMatch(/channelId: sendFrom/);
    const replyBlock = route.slice(route.indexOf('body.action === "reply"'), route.indexOf('body.action === "react"'));
    expect(replyBlock).not.toMatch(/reassignConversationChannel/);
  });

  it("the refusal names the open numbers so the button can say where", () => {
    expect(route).toMatch(/openElsewhereNumbers/);
  });

  it("Live Chat offers 'Reply from <number> instead' and resends with that number", () => {
    expect(page).toMatch(/Reply from \{/);
    expect(page).toMatch(/fromChannelId/);
  });
});

// The Inbox in plain words (4 Dec). Same buttons, same actions; what they say
// is for someone with no training. The internal words ("bot", "escalate",
// "LSQ", "BOT OFF") are gone from the screen.
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";

const page = readFileSync(`${process.cwd()}/src/app/admin/page.tsx`, "utf8");
const chatView = page.slice(page.indexOf("function ChatView("), page.indexOf("\nfunction ", page.indexOf("function ChatView(") + 20));
const liveChat = page.slice(page.indexOf("function LiveChatTab("), page.indexOf("\nfunction ", page.indexOf("function LiveChatTab(") + 20));

describe("the chat list", () => {
  it("says what each marker means", () => {
    expect(liveChat).toContain("Waiting for reply");
    expect(liveChat).toContain("Needs a person");
    expect(liveChat).toContain("AI replying");
    expect(liveChat).not.toContain("BOT OFF");
    expect(liveChat).not.toContain(">ESCALATED<");
  });
  it("shows the CRM dot only when something is wrong", () => {
    expect(liveChat).toMatch(/crmOn && crmProblem\(crmStatusFor\(c, crmChats\)\) && <CrmChatDot/);
  });
  it("has no second title above the list; the tab already names it", () => {
    expect(liveChat).not.toContain(': "Live Chat"} <span');
  });
});

describe("the open chat", () => {
  it("buttons say what they do", () => {
    expect(chatView).toContain('"Stop AI replies"');
    expect(chatView).toContain('"Let AI reply"');
    expect(chatView).toContain(">Needs a person</button>");
    expect(chatView).toContain(">Mark as handled</button>");
    expect(chatView).not.toMatch(/Turn bot (on|off)|>Escalate<|>Mark active</);
  });
  it("the status chip is in words", () => {
    expect(chatView).toContain("{CHAT_STATUS_WORDS[conv.status] ?? conv.status}");
  });
  it("the CRM chip names LeadSquared, not LSQ", () => {
    expect(page).not.toContain("LSQ · {label}");
  });
  it("the 24-hour notice is short and says what to do", () => {
    expect(chatView).toContain("It&apos;s been over 24 hours since they last wrote");
    expect(chatView).not.toContain("free-form replies won");
  });
  it("the reply box has no keyboard code in it", () => {
    expect(chatView).toContain('placeholder="Type your reply. Type / for saved replies."');
  });
  it("less-used details are folded under More details", () => {
    expect(chatView).toContain("More details: AI persona, lead journey, source");
    expect(chatView).toContain("{moreDetails && conv && (");
  });
});

describe("the shell", () => {
  // A tab strip above the Inbox (ff2f17d) pushed it taller than the screen:
  // the top bar scrolled away and the messages slid down. Nothing sits above it.
  it("the Inbox fills the screen under the top bar, without scrolling the page", () => {
    expect(liveChat).toContain('<div className="-m-6 h-[calc(100vh-64px)] flex flex-col bg-white overflow-hidden">');
    expect(page).not.toContain("--tabbar");
    expect(page).not.toContain('role="tablist" aria-label="Screens in this section"');
  });
});

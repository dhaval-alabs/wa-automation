// "I messaged number A and it shows under B": a chat is listed under the
// number that OWNS it (replies go out from the owner), while the customer can
// write to any number. The screen now says both, plainly, every time.
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";

const page = readFileSync(`${process.cwd()}/src/app/admin/page.tsx`, "utf8");

describe("the chat says where the customer wrote and where replies go", () => {
  it("the header names the owner as the number replies go out from", () => {
    expect(page).toContain('title="Replies to this chat go out from this number (it owns the chat)">Replies from · {c.name}</span>');
  });
  it("and, when they wrote somewhere else, the number their last message arrived on", () => {
    // Inside the chips row, which renders only with a conversation (4 Dec header).
    expect(page).toContain("{lastInboundOn && lastInboundOn !== conv.channelId && (");
    expect(page).toContain("Last message on · {numberName(lastInboundOn)}");
  });
  it("the latest message is the customer's last inbound, including one with no listed number", () => {
    expect(page).toContain('const lastInbound = [...messages].reverse().find(m => m.role === "user");');
    expect(page).toContain("const lastInboundOn = lastInbound ? (lastInbound.channelId ?? MAIN_NUMBER) : null;");
  });
  it("a message on a number that is not listed reads as the main number, never 'unknown number'", () => {
    expect(page).not.toContain('"unknown number"');
    expect(page).toContain('const MAIN_NUMBER = "__main__";');
  });
  it("hand-over is only offered to a listed number (the main number has no entry to hand to)", () => {
    expect(page).toContain("{offOwnerChannel !== MAIN_NUMBER && (");
  });
});

describe("the number filter says it filters by owner", () => {
  it("labels and explains it as ownership, not where messages arrived", () => {
    expect(page).toContain('title="Show the chats each number owns. A chat stays with its owner even when the customer writes to another number; the chat header shows both."');
    expect(page).toContain('"Owned by any number"');
  });
});

describe("so it can't quietly happen again", () => {
  it("the health check warns while the main number has no entry in Settings → Numbers", () => {
    const health = readFileSync(`${process.cwd()}/src/lib/health.ts`, "utf8");
    const at = health.indexOf('key: "env_number_unlisted"');
    expect(at).toBeGreaterThan(health.indexOf("if (envPhoneId && !all.some(c => c.phoneId === envPhoneId)"));
    expect(health.slice(at, at + 200)).toContain("warn: true");
  });
});

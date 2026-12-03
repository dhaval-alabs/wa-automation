// Home (4 Dec): what needs you now, what you want to do, and, for a business
// still setting up, the few steps to get going. Plain words only.
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { needsYou, setupSteps, greeting } from "../homeitems";

describe("what needs you now", () => {
  it("nothing to do says so", () => {
    expect(needsYou({ waiting: 0, isAdmin: true })).toEqual([]);
  });
  it("chats waiting for a person come first", () => {
    const items = needsYou({ waiting: 54, isAdmin: false, crm: { configured: true, state: "failing", detail: "Not reaching LeadSquared. LeadSquared is busy right now." } });
    expect(items).toEqual([{ key: "waiting", tone: "warn", text: "54 chats are waiting for a person to reply.", action: "Reply now", tab: "livechat", intent: { filter: "needs_reply" } }]);
  });
  it("one chat reads as one", () => {
    expect(needsYou({ waiting: 1, isAdmin: false })[0].text).toBe("1 chat is waiting for a person to reply.");
  });
  it("an admin also hears about problems they can fix", () => {
    const items = needsYou({ waiting: 0, isAdmin: true, rejectedTemplates: 2, crm: { configured: true, state: "failing", detail: "Not reaching LeadSquared. LeadSquared is busy right now." } });
    expect(items.map(i => [i.key, i.text, i.tab])).toEqual([
      ["crm", "Not reaching LeadSquared. LeadSquared is busy right now.", "integrations"],
      ["templates", "2 message templates were rejected by Meta.", "templates"],
    ]);
  });
  it("a CRM that is only catching up is not a problem", () => {
    expect(needsYou({ waiting: 0, isAdmin: true, crm: { configured: true, state: "syncing", detail: "3 updates waiting" } })).toEqual([]);
  });
});

describe("getting started", () => {
  const none = { hasNumber: false, approvedTemplates: 0, contacts: 0, broadcasts: 0, knowledgeDocs: 0 };
  it("five steps in order, each with where to do it", () => {
    expect(setupSteps(none).map(s => [s.label, s.tab, s.done])).toEqual([
      ["Connect your WhatsApp number", "settings", false],
      ["Get a message template approved", "templates", false],
      ["Add your contacts", "contacts", false],
      ["Send your first broadcast", "broadcast", false],
      ["Teach the AI about your business", "assistant", false],
    ]);
  });
  it("ticks what is done", () => {
    const s = setupSteps({ ...none, hasNumber: true, contacts: 10 });
    expect(s.filter(x => x.done).map(x => x.tab)).toEqual(["settings", "contacts"]);
  });
});

describe("greeting", () => {
  it("by the time of day, with the first name", () => {
    expect(greeting(8, "Asha Rao")).toBe("Good morning, Asha");
    expect(greeting(14, "")).toBe("Good afternoon");
    expect(greeting(20, "a@b.com")).toBe("Good evening");
  });
});

describe("wiring", () => {
  const page = readFileSync(`${process.cwd()}/src/app/admin/page.tsx`, "utf8");
  it("Home shows the three parts and drops the technical side panel", () => {
    expect(page).toContain("What needs you now");
    expect(page).toContain("What do you want to do?");
    expect(page).toContain("Getting started");
    expect(page).not.toContain("function HomeRail");
    expect(page).not.toContain("GROUNDING_AUDIT");
  });
});

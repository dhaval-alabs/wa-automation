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
  it("with no name saved, uses the first word of the email address", () => {
    expect(greeting(14, "", "priyesh@example.com")).toBe("Good afternoon, Priyesh");
    expect(greeting(9, "  ", "asha.rao@example.com")).toBe("Good morning, Asha");
    expect(greeting(9, "", "sales2@example.com")).toBe("Good morning, Sales");
    expect(greeting(9, "", "123@example.com")).toBe("Good morning");
    expect(greeting(9, "Ravi", "x@example.com")).toBe("Good morning, Ravi");
  });
});

describe("wiring", () => {
  const page = readFileSync(`${process.cwd()}/src/app/admin/page.tsx`, "utf8");
  const home = page.slice(page.indexOf("function HomeTab("), page.indexOf("\nfunction ", page.indexOf("function HomeTab(") + 20));
  it("Home shows the numbers first, then what needs you, then what to do", () => {
    const at = (s: string) => { const i = home.indexOf(s); expect(i, s).toBeGreaterThan(-1); return i; };
    expect(at("Your numbers")).toBeLessThan(at("What needs you now"));
    expect(at("What needs you now")).toBeLessThan(at("What do you want to do?"));
    expect(home).toContain("Getting started");
  });
  it("keeps the side panel of usage numbers (4 Dec: it is important)", () => {
    expect(home).toContain("<HomeRail goTo={goTo} />");
    expect(page).toContain("function HomeRail");
    expect(page).toContain("Inbox pulse");
    expect(page).not.toContain("GROUNDING_AUDIT"); // no setup jargon on the panel
  });
  // /system/status counts only the latest 200 chats, so Home once said
  // "200 chats, 18 need a person" beside "6,657 open, 201 need a person".
  it("the top numbers are exact counts, not a count of the latest 200 chats", () => {
    expect(home).not.toContain("/api/admin/system/status");
    expect(home).toContain("week.conversations.total");
    expect(home).toContain("week.conversations.escalated");
  });
  it("greets by name, falling back to the email", () => {
    expect(page).toContain("name={me?.name ?? \"\"} email={me?.email ?? \"\"}");
  });
});

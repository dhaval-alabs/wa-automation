// The menu by job (4 Dec, approach B): a handful of plain jobs instead of 25
// screens. Every screen stays, inside the job it serves, so nothing the portal
// does is lost.
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { JOBS, jobOf, jobsFor, screenFor } from "../portal-jobs";
import { canOpenTab, type Tab } from "../portal-tabs";

const read = (p: string) => readFileSync(`${process.cwd()}/${p}`, "utf8");
const ALL_TABS: Tab[] = ["home", "livechat", "broadcast", "ads", "instagram", "facebook", "webchat", "assistant", "flows", "sequences",
  "catalog", "growth", "handlehub", "aihub", "templates", "forms", "analytics", "contacts", "pipeline", "campaigns", "team", "optouts",
  "settings", "security", "integrations"];

describe("the jobs", () => {
  it("are few, in plain words", () => {
    expect(JOBS.map(j => j.label)).toEqual(["Home", "Chats", "Send a message", "People", "Results", "Automatic replies", "Settings"]);
  });
  it("every screen lives in exactly one job", () => {
    const placed = JOBS.flatMap(j => j.screens.map(s => s.tab));
    expect([...placed].sort()).toEqual([...ALL_TABS].sort());
  });
  it("each screen has a plain label and each job says what it is for", () => {
    for (const j of JOBS) {
      expect(j.help.length, j.key).toBeGreaterThan(20);
      for (const s of j.screens) expect(s.label, s.tab).toMatch(/^[A-Z][A-Za-z &-]+$/);
    }
  });
  it("knows which job a screen belongs to", () => {
    expect(jobOf("templates").key).toBe("send");
    expect(jobOf("campaigns").key).toBe("results");
    expect(jobOf("sequences").key).toBe("auto");
    expect(jobOf("livechat").key).toBe("chats");
  });
});

describe("each person sees only jobs they can work in", () => {
  const member = { role: "member", team: "ops" as const };
  const can = (t: Tab) => canOpenTab(member, t);
  it("a member's jobs hold only their screens; empty jobs disappear", () => {
    const jobs = jobsFor(can);
    expect(jobs.map(j => j.key)).toEqual(["home", "chats", "send", "people", "results", "settings"]);
    expect(jobs.find(j => j.key === "settings")!.screens.map(s => s.tab)).toEqual(["security"]);
    expect(jobs.flatMap(j => j.screens.map(s => s.tab)).every(can)).toBe(true);
  });
  it("an admin sees every job", () => {
    expect(jobsFor(() => true).length).toBe(JOBS.length);
  });
});

describe("opening a job", () => {
  it("goes back to the screen last used in it, else its first screen", () => {
    const can = () => true;
    expect(screenFor("send", can, {})).toBe("broadcast");
    expect(screenFor("send", can, { send: "templates" })).toBe("templates");
  });
  it("never to a screen the person can't open", () => {
    const can = (t: Tab) => t !== "templates";
    expect(screenFor("send", can, { send: "templates" })).toBe("broadcast");
  });
});

describe("wiring", () => {
  const page = read("src/app/admin/page.tsx");
  // 4 Dec: the job sidebar was rejected; every screen stays in the grouped
  // sidebar. Jobs now only drive Home's "What do you want to do?" cards.
  it("jobs drive Home's shortcut cards, not the sidebar", () => {
    expect(page).toContain("jobsFor(canOpen)");
    expect(page).toContain("openJob={k => goTo(screenFor(k, canOpen, {}))}");
    expect(page).toContain("const NAV_GROUPS");
    expect(page).not.toContain("data-tour={`nav-${j.key}`}");
  });
});

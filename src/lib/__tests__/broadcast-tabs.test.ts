// The Broadcast screen's three parts are places to go, not actions (4 Dec):
// they read as tabs with an underline, not as filled buttons.
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";

const page = readFileSync(`${process.cwd()}/src/app/admin/page.tsx`, "utf8");
const start = page.indexOf("function BroadcastTab(");
const tab = page.slice(start, page.indexOf("\nfunction ", start + 20));

describe("Broadcast switcher", () => {
  it("is a tab bar", () => {
    expect(tab).toContain('role="tablist"');
    expect(tab).toContain('role="tab"');
    expect(tab).toContain("aria-selected={sub === p.key}");
  });
  it("does not look like a row of buttons", () => {
    expect(tab).not.toContain("aria-pressed={sub === p.key}");
    expect(tab).not.toMatch(/active \? "bg-brand-700 text-white"/);
    expect(tab).toContain("border-b-2");
  });
  it("shows the chosen part in green: underline, words and icon", () => {
    // brand-800 is not in tailwind.config.ts, so it drew nothing and the
    // label stayed grey under a green line (4 Dec).
    expect(tab).toMatch(/active \? "border-brand-700 text-brand-700 /);
    expect(tab).not.toContain("text-brand-800");
  });
});

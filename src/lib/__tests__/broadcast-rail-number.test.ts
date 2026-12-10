// Broadcast's side panel (daily sending limit, template counts) must describe
// the number picked at the top of the screen — not the company's number. It
// fetched both with no number named, so a business saw "couldn't check" and the
// company's template counts (10 Dec).
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";

const page = readFileSync(`${process.cwd()}/src/app/admin/page.tsx`, "utf8");
const rail = page.slice(page.indexOf("function BroadcastRail("), page.indexOf("function BroadcastRail(") + 2500);

describe("Broadcast side panel follows the picked number", () => {
  it("is given the picked number", () => {
    expect(page).toContain("<BroadcastRail goTo={goTo} preview={previewCard} channelId={channelId} />");
  });
  it("names that number when it asks for limits and templates", () => {
    expect(rail).toContain("fetch(`/api/admin/broadcast/limits${numberQs}`)");
    expect(rail).toContain("fetch(`/api/admin/templates${numberQs}`)");
    expect(rail).not.toContain('fetch("/api/admin/broadcast/limits")');
    expect(rail).not.toContain('fetch("/api/admin/templates")');
  });
});

describe("Numbers tab keeps the pickers' company-number flag in step", () => {
  it("sets DEPLOYMENT_NUMBER wherever it refreshes the shared list", () => {
    const i = page.indexOf("CHANNELS_CACHE = d.channels ?? [];");
    expect(i).toBeGreaterThan(0);
    expect(page.slice(i, i + 400)).toContain("DEPLOYMENT_NUMBER = !!d.envPrimary?.phoneId");
  });
});

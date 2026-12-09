// The 12 November portal audit: each finding, pinned so it cannot come back.
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";

const read = (p: string) => readFileSync(`${process.cwd()}/src/${p}`, "utf8");
const store = read("lib/store.ts");
const page = read("app/admin/page.tsx");

describe("sends and counts", () => {
  it("'today' is the business's day, not the UTC server's", () => {
    expect(store).not.toMatch(/setHours\(0, 0, 0, 0\)/);
    expect(store.match(/startOfDayIn\(new Date\(\)\)/g)?.length).toBeGreaterThanOrEqual(2);
  });
  it("finds every campaign with messages waiting, not just those in the first 1,000 queue rows", () => {
    const fn = store.slice(store.indexOf("export async function campaignsWithPending"), store.indexOf("export async function campaignsWithPending") + 900);
    expect(fn).toMatch(/q\.not\("campaign_id", "in"/);
  });
  it("AI follow-ups page the flows in progress", () => {
    expect(read("lib/followups.ts")).toMatch(/pageAll<\{ conversation_id: string \}>/);
  });
  it("capped reads that fed stats are paged", () => {
    expect(read("lib/links.ts")).not.toMatch(/\.limit\(20000\)/);
    expect(read("lib/router/metrics.ts")).not.toMatch(/\.limit\(10000\)/);
  });
});

describe("live chat filters", () => {
  it("are applied by the server, before the list is cut to a page", () => {
    expect(store).toMatch(/if \(opts\.only === "needs_reply"\) q = q\.eq\("needs_reply", true\);/);
    expect(read("app/api/admin/conversations/route.ts")).toMatch(/order: "activity", only(, search)? \}/);
    expect(page).toMatch(/if \(filter !== "all"\) p\.set\("only", filter\);/);
  });
});

describe("actions say when they fail", () => {
  it("no action in the portal fires a request and ignores the answer", () => {
    const bare = page.split("\n").filter(l =>
      /await fetch\([^\n]*method: "(POST|PATCH|DELETE|PUT)"[^\n]*\);\s*$/.test(l)
      && !/(const|let) [^=]+= await fetch|= await fetch|return await fetch/.test(l)
      && !/logout|otp\/send|meta\/drafts/.test(l));
    expect(bare).toEqual([]);
  });
  it("the notice host is mounted for every admin screen", () => {
    expect(read("app/admin/layout.tsx")).toContain("<NoticeHost />");
  });
  it("no browser pop-ups", () => {
    expect(page.replace(/^\s*\/\/.*$/gm, "")).not.toMatch(/(?<![A-Za-z.])alert\(/);
    expect(read("app/admin/flows/[id]/page.tsx")).not.toMatch(/(?<![A-Za-z.])alert\(/);
  });
  it("every delete button asks first", () => {
    const unguarded = page.split("\n").filter(l => /onClick=\{[^\n]*method: "DELETE"/.test(l) && !/ask\(/.test(l));
    expect(unguarded).toEqual([]);
  });
});

describe("contacts export", () => {
  it("exports everyone who matches, using the list's own filters", () => {
    expect(page).toMatch(/\/api\/admin\/contacts\?\$\{listParams\(off, 500\)\}/);
    expect(page).not.toMatch(/const rows = selected\.size \? contacts\.filter\(c => selected\.has\(c\.id\)\) : visible;/);
  });
});

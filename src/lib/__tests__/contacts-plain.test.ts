// Contacts in plain words (4 Dec). Broadcast calls a saved group of people a
// "list"; Contacts called the same thing a "batch". One thing, one word.
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";

const page = readFileSync(`${process.cwd()}/src/app/admin/page.tsx`, "utf8");
const tab = page.slice(page.indexOf("function ContactsTab({ goTo }"), page.indexOf("function failTone(pct: number)"));
const profile = page.slice(page.indexOf("function ContactProfile("), page.indexOf("function ContactsTab({ goTo }"));
// Words a person reads: JSX text, and string or template literals, with
// comments taken out first.
const shown = (raw: string) => { const src = raw.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, ""); return [
  ...[...src.matchAll(/>([^<>{}]*[A-Za-z][^<>{}]*)</g)].map(m => m[1]),
  ...[...src.matchAll(/"([^"\n]*\s[^"\n]*)"/g)].map(m => m[1]),
  ...[...src.matchAll(/`([^`\n]*\s[^`\n]*)`/g)].map(m => m[1]),
].filter(t => !/className|px-|py-|text-\[|\/api\/|useState|const \[/.test(t)); };

describe("Contacts says list, not batch", () => {
  it("nothing on the screen says batch", () => {
    // A word, not code: not d.batch, batches.filter or setBatch.
    const left = shown(tab).filter(t => /(?<![.\w])batch(es)?(?![.\w(])/i.test(t)
      // The spreadsheet column people already have is still read by that name.
      && !/Batch Name/.test(t));
    expect(left).toEqual([]);
  });
  it("the toolbar, filter and selection bar use list", () => {
    expect(tab).toContain("<option value=\"\">All lists</option>");
    expect(tab).toContain("Add to a list…");
    expect(tab).toContain('title="Lists"');
    expect(tab).not.toContain('<p className="text-sm font-bold text-brand-dark">Lists</p>'); // the panel title already says it
    expect(tab).not.toContain("skipped on marketing");
  });
});

describe("a contact's profile", () => {
  it("has no shouting chips and plain section names", () => {
    expect(profile).not.toMatch(/>FIRST CONTACT<|>ESCALATED</);
    expect(profile).toContain(">First contact<");
    expect(profile).toContain(">Needs a person<");
    expect(profile).toContain("Broadcasts they got");
    expect(profile).not.toContain("Lead details — collected by AI, flows & forms");
    expect(profile).toContain(">Details we know<");
  });
  it("says where they came from and what happened in words", () => {
    expect(profile).toContain("sourceWords(c.source)");
    expect(profile).not.toContain("c.source?.toUpperCase()");
    expect(profile).not.toMatch(/"Msgs from lead"|"Replies to lead"|"Campaigns read"|>User journey/);
    expect(profile).toContain("humanizeKey(k)");
  });
});

describe("Mindbird is for any business", () => {
  it("examples on Contacts are not from one industry", () => {
    expect(tab + profile).not.toMatch(/Data Analytics|weekend batch/i);
  });
});

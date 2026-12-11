// The screens for the "Personal chat" button: the builder offers it on new
// templates and sends it the way the server expects, and Settings → Numbers
// has the card that links each personal line to its LeadSquared user.
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";

const page = readFileSync(`${process.cwd()}/src/app/admin/page.tsx`, "utf8");
const fn = (name: string) => page.slice(page.indexOf(`function ${name}(`), page.indexOf("\nfunction ", page.indexOf(`function ${name}(`) + 20));

describe("the template builder", () => {
  it("offers Personal chat on a new standard template only, never on a carousel card or an edit", () => {
    expect(fn("TplButtonEditor")).toContain('{(personal || b.type === "PERSONAL") && <option value="PERSONAL">Personal chat</option>}');
    expect(page).toContain("<TplButtonEditor btns={buttons} max={10} onChange={setButtons} personal={!editing} />");
    expect(page).toMatch(/<TplButtonEditor btns=\{c\.buttons\} max=\{2\} onChange=\{b => setCard\(i, \{ buttons: b \}\)\} \/>/);
  });

  it("sends it as a link button carrying the typed message", () => {
    expect(fn("serializeTplButtons")).toContain('b.type === "PERSONAL" ? { type: "URL", text: b.text, url: personalTarget(b.prefill) }');
  });

  it("counts it as one of the two links, and says where to link the lines", () => {
    expect(page).toContain('buttons.filter(b => b.type === "URL" || b.type === "PERSONAL").length > 2');
    expect(page).toContain("Settings → Numbers → Personal chat");
  });
});

describe("Settings → Numbers", () => {
  it("has the Personal chat card, for admins", () => {
    expect(page).toContain('{section === "numbers" && isAdmin && <PersonalChatCard />}');
  });

  it("reads and saves the links through its own route, only what changed", () => {
    const card = fn("PersonalChatCard");
    expect(card).toContain('fetch("/api/admin/personal-chat")');
    expect(card).toContain("links: Object.fromEntries(changed.map(");
    // a suggestion is shown as one, never saved behind the admin's back
    expect(card).toContain("suggested by name, check it");
  });
});

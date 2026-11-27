// The simple rule editor's wiring (the behaviour of its picks is rulesimple.test.ts).
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";

const page = readFileSync(`${process.cwd()}/src/app/admin/page.tsx`, "utf8");
const ui = readFileSync(`${process.cwd()}/src/components/rule-editor.tsx`, "utf8");

describe("the simple rule editor", () => {
  it("is the Drawer's direct child and fetches its choices", () => {
    expect(page).toMatch(/<Drawer open=\{!!editing\}[\s\S]{0,400}<RuleEditor /);
    expect(page).toContain('fetch("/api/admin/api-rules/choices")');
  });
  it("asks for no typed codes: no one-per-line values box, no free event-key box", () => {
    expect(page).not.toContain("Template variables <span");
    expect(page).not.toContain('placeholder="event key, e.g. demo_booked"');
    expect(ui).toContain("Another event… (type its name)");
  });
  it("shows the rule in plain words and checks it before saving", () => {
    expect(ui).toContain("describeRule(");
    expect(ui).toContain("formProblem(");
    expect(ui).toContain("onSave(formToRule(");
  });
  it("keeps Mindbird's copy free of any one industry", () => {
    expect(ui).not.toMatch(/masterclass|webinar|session|student|course|admission/i);
  });
});

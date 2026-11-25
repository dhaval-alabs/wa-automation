// Contacts: show any saved field (contact attribute) as a column, remember the
// choice per browser, and carry the shown fields into the export.
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { fieldKeysOf, fieldValueText, readShownFields, COLUMNS_STORAGE_KEY, MAX_SHOWN_FIELDS } from "../contactcolumns";

const people: { attributes: Record<string, string> }[] = [
  { attributes: { city: "Pune", score: "hot", joined_at: "2026-11-17T08:35:00.000Z" } },
  { attributes: { city: "Delhi", score: "" } },
  { attributes: { plan: "gold" } },
];

describe("which fields can be shown", () => {
  it("every field on the listed people, most filled first, empties not counted", () => {
    expect(fieldKeysOf(people, [])).toEqual(["city", "joined_at", "plan", "score"]);
  });
  it("a field already shown stays in the list even when nobody on this page has it", () => {
    expect(fieldKeysOf(people, ["course"])).toContain("course");
  });
});

describe("how a value reads", () => {
  it("dates read as dates; everything else as written; nothing is a dash", () => {
    expect(fieldValueText("2026-11-17T08:35:00.000Z")).not.toContain("T08:35");
    expect(fieldValueText("hot")).toBe("hot");
    expect(fieldValueText(undefined)).toBe("—");
    expect(fieldValueText("")).toBe("—");
    expect(fieldValueText("2026")).toBe("2026");   // a bare number is not a date
  });
});

describe("remembering the choice", () => {
  it("reads what was saved, and copes with nothing, junk, or storage that throws", () => {
    const store = (v: string | null) => ({ getItem: (k: string) => (k === COLUMNS_STORAGE_KEY ? v : null) });
    expect(readShownFields(store(JSON.stringify(["city", "score"])))).toEqual(["city", "score"]);
    expect(readShownFields(store(null))).toEqual([]);
    expect(readShownFields(store("{not json"))).toEqual([]);
    expect(readShownFields(store(JSON.stringify([1, "ok", null])))).toEqual(["ok"]);
    expect(readShownFields({ getItem: () => { throw new Error("blocked"); } })).toEqual([]);
    expect(readShownFields(store(JSON.stringify(Array.from({ length: 40 }, (_, i) => `f${i}`))))).toHaveLength(MAX_SHOWN_FIELDS);
  });
});

describe("the contacts screen", () => {
  const page = readFileSync(`${process.cwd()}/src/app/admin/page.tsx`, "utf8");
  const tab = page.slice(page.indexOf("function ContactsTab({ goTo }"), page.indexOf("function failTone(pct: number)"));
  const toolbar = tab.slice(tab.indexOf("{/* The toolbar holds only"), tab.indexOf('aria-label="Quick views"'));
  const viewRow = tab.slice(tab.indexOf('aria-label="Quick views"'), tab.indexOf("{/* The selection bar"));
  it("the toolbar fits on one line: Columns sits with the table's view controls, not in the toolbar", () => {
    expect(toolbar).not.toContain('togglePanel("columns")');
    expect(viewRow).toContain('togglePanel("columns")');
  });
  it("pick a batch right above the table and the list shows only its people, at once", () => {
    expect(viewRow).toContain('aria-label="Show one batch"');
    expect(viewRow).toContain("value={applied.batchId}");
    expect(viewRow).toContain("setApplied(prev => ({ ...prev, batchId: e.target.value }))");
    expect(viewRow).toContain('<option value="">All batches</option>');
  });
  it("an open panel's button stays readable when hovered: only colours the theme defines", () => {
    const styles = tab.slice(tab.indexOf("const toolbarBase"), tab.indexOf("const activeFiltersList"));
    expect(styles).toContain('open: "bg-ink-950 border-ink-950 text-white hover:bg-ink-900"');
    expect(tab).not.toMatch(/ink-800/);
    // The open look is not layered over the idle look, whose pale hover would win.
    expect(toolbar).not.toMatch(/\$\{toolbarBtn\} \$\{show/);
  });
  it("picks fields in an overlay, shows each as a column, and exports them", () => {
    expect(tab).toMatch(/<Drawer open=\{showColumns\}/);
    expect(tab).toContain("{shownFields.map(k => <th");
    expect(tab).toContain("fieldValueText(c.attributes?.[k])");
    expect(tab).toContain("...shownFields.map(k => c.attributes?.[k] ?? \"\")");
  });
});

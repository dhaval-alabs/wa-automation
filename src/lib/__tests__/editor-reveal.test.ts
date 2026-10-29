// Editors open as overlays, never inline.
//
// Every editor in admin/page.tsx used to render where it sat in the layout —
// often far below the button that opened it — and opening a second one stacked
// it on the first. People could not tell what was open or where they had
// clicked. A scroll-into-view hook papered over the first half; it could not
// fix the stacking. So editors now open in a side panel (Drawer) or a pop-up
// (Modal) from src/components/overlay.tsx: above the page, titled, one at a
// time.
//
// The behaviour lives in React, which this suite cannot run. What it CAN hold
// is the convention: an editor's open state is a variable called `form` or
// `editing`, and the element it opens must be the child of an overlay — so an
// editor copied into the page flow fails here instead of in somebody's hands.
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";

const SRC = readFileSync("src/app/admin/page.tsx", "utf8");
const LINES = SRC.split("\n");
const OVERLAY = readFileSync("src/components/overlay.tsx", "utf8");

describe("editors open as overlays", () => {
  it("finds the editor overlays at all — the scan is not silently matching nothing", () => {
    const overlays = LINES.filter(l => /^\s*<Drawer open=\{!!(form|editing)\}/.test(l));
    expect(overlays.length).toBeGreaterThanOrEqual(11);
  });

  it("no editor renders inline in the page flow", () => {
    // `{form && (` followed by a <div>/<section> on the next line is the old
    // inline shape. Inside an overlay the guard sits on the same line as the
    // element ({form && (<div …), directly under the <Drawer>/<Modal>.
    const inline = LINES.flatMap((l, i) => {
      if (!/^\s*\{(form|editing) && \($/.test(l)) return [];
      if (!/^\s*<(div|section)\s/.test(LINES[i + 1] ?? "")) return [];
      return [`line ${i + 1}: ${l.trim()}`];
    });
    expect(inline, "an editor that opens inline pushes the page around and stacks on other editors").toEqual([]);
  });

  it("every editor element sits directly inside its overlay", () => {
    const orphans = LINES.flatMap((l, i) => {
      if (!/^\s*\{(form|editing) && \(<(div|section) /.test(l)) return [];
      return /<(Drawer|Modal)\b/.test(LINES[i - 1] ?? "") || /^\s*(title|subtitle|footer|width|size)=/.test(LINES[i - 1] ?? "") ? [] : [`line ${i + 1}`];
    });
    expect(orphans).toEqual([]);
  });

  it("the old scroll-into-view workaround is gone", () => {
    expect(SRC).not.toMatch(/useRevealOnOpen/);
  });
});

describe("the overlays themselves", () => {
  it("close on Escape, and on the backdrop", () => {
    expect(OVERLAY).toMatch(/e\.key === "Escape"\) onClose\(\)/);
    expect((OVERLAY.match(/onClick=\{onClose\}/g) ?? []).length).toBeGreaterThanOrEqual(4);   // backdrop + ✕, for each of the two
  });

  it("hold the page behind still while open, and give it back after", () => {
    expect(OVERLAY).toMatch(/document\.body\.style\.overflow = "hidden"/);
    expect(OVERLAY).toMatch(/document\.body\.style\.overflow = prev/);
  });

  it("are announced as dialogs with their title", () => {
    expect((OVERLAY.match(/role="dialog" aria-modal="true" aria-labelledby=\{titleId\}/g) ?? []).length).toBe(2);
  });
});

describe("Contacts opens one thing at a time, above the table", () => {
  it("Batches, Add and Import are overlays; only the filter stays with the table", () => {
    expect(SRC).toMatch(/<Drawer open=\{showBatches\}/);
    expect(SRC).toMatch(/<Modal open=\{showAdd\}/);
    expect(SRC).toMatch(/<Drawer open=\{showImport\}/);
    expect(SRC).toMatch(/\{panel === "filter" && \(/);
  });
});

describe("the sequence editor sits with the list it edits", () => {
  it("renders before the configuration panels, not after them", () => {
    const editor = LINES.findIndex(l => l.includes("No sequences yet."));
    const coverage = LINES.findIndex(l => l.includes("<FunnelCoverage seqs="));
    const lsq = LINES.findIndex(l => l.includes("<LsqDripPanel seqs="));
    expect(editor).toBeGreaterThan(-1);
    expect(coverage).toBeGreaterThan(editor);
    expect(lsq).toBeGreaterThan(coverage);
  });
});

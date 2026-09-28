// Opening an edit panel has to move the page to it.
//
// Every editor in admin/page.tsx renders where it sits in the layout, which is
// routinely far below the button that opens it. The Sequences editor sat under
// five configuration panels, so clicking Edit on the first row looked like
// nothing happened — the form was open and off-screen, and the only clue was a
// scrollbar that had got longer.
//
// The behaviour lives in a React hook, which this suite cannot run. What it
// CAN do is hold the invariant that made the bug possible in the first place:
// a panel that opens and is never revealed. Every `{x && (` editor block must
// carry the ref, and a new one added without it fails here rather than being
// found by somebody clicking Edit in production.
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";

const SRC = readFileSync("src/app/admin/page.tsx", "utf8");
const LINES = SRC.split("\n");

/**
 * The edit panels, found by the convention this file actually follows: the
 * open/closed state is held in a variable called `form` or `editing`, and the
 * panel is the element directly inside the conditional.
 *
 * Deliberately narrow. A first attempt matched every `{x && (` wrapping a div
 * and caught thirty-odd ordinary conditional sections — a banner, an empty
 * state, a closed-window notice — none of which anybody opens, and none of
 * which should scroll the page.
 *
 * What this cannot catch: a twelfth editor whose state is called something
 * else. That is a real hole and it is worth naming rather than papering over.
 * It catches the regression that is actually likely, which is a new panel
 * copied from one of these eleven.
 */
function editorPanels(): { line: number; cond: string; el: string }[] {
  const out: { line: number; cond: string; el: string }[] = [];
  LINES.forEach((l, i) => {
    const m = /^\s*\{(form|editing) && \($/.exec(l);
    if (!m) return;
    const next = LINES[i + 1] ?? "";
    if (!/^\s*<(div|section)\s/.test(next)) return;
    out.push({ line: i + 1, cond: m[1], el: next });
  });
  return out;
}

describe("edit panels reveal themselves", () => {
  it("finds the editor panels at all — the scan is not silently matching nothing", () => {
    expect(editorPanels().length).toBeGreaterThanOrEqual(11);
  });

  it("every one carries the reveal ref", () => {
    const missing = editorPanels().filter(p => !p.el.includes("ref={editorRef}"));
    expect(
      missing.map(p => `line ${p.line}: {${p.cond} && (`),
      "an edit panel that opens without scrolling into view is invisible to the person who opened it",
    ).toEqual([]);
  });

  it("the hook only fires on the transition into open", () => {
    // Reacting to every render would drag the page back to the top of the form
    // on each keystroke, which is worse than the bug it fixes.
    const hook = SRC.slice(SRC.indexOf("function useRevealOnOpen"), SRC.indexOf("function useRevealOnOpen") + 900);
    expect(hook).toMatch(/wasOpen\.current/);
    expect(hook).toMatch(/open && !wasOpen\.current/);
  });

  it("honours a reduced-motion preference", () => {
    const hook = SRC.slice(SRC.indexOf("function useRevealOnOpen"), SRC.indexOf("function useRevealOnOpen") + 900);
    expect(hook).toMatch(/prefers-reduced-motion/);
  });
});

describe("the sequence editor sits with the list it edits", () => {
  it("renders before the configuration panels, not after them", () => {
    // Scrolling fixes the invisibility; ordering fixes where you are left
    // standing after Save or Cancel. Under five panels, that was the bottom of
    // the page with the list out of sight.
    const editor = LINES.findIndex(l => l.includes("No sequences yet."));
    const coverage = LINES.findIndex(l => l.includes("<FunnelCoverage seqs="));
    const lsq = LINES.findIndex(l => l.includes("<LsqDripPanel seqs="));
    expect(editor).toBeGreaterThan(-1);
    expect(coverage).toBeGreaterThan(editor);
    expect(lsq).toBeGreaterThan(coverage);
  });
});

// Screens sit in the middle on very wide monitors.
//
// 11 Dec 2026: on a 3440px-wide monitor Settings sat against the menu with
// two thirds of the screen empty on the right. Most screens cap their width
// (a column like max-w-5xl, or a page plus a side panel) and nothing centred
// the capped block, so the wider the monitor, the bigger the empty band.
//
// From 2000px up, each screen's capped block is centred. Below that (laptops
// and ordinary 1920px monitors) nothing moves. The layout itself needs a
// browser; what this suite holds is the convention, so a new screen with a
// capped root fails here rather than on somebody's monitor.
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";

const PAGE = readFileSync("src/app/admin/page.tsx", "utf8");
const WIDE = "min-[2000px]:";

/** The screen components the main area renders: `{tab === "x" && <XTab`. */
const SCREENS = [...PAGE.matchAll(/\{tab === "[a-z]+" && <([A-Z][A-Za-z]+)/g)].map(m => m[1]);

/** The className of the element a screen returns (the line after its top-level `return (`). */
function rootClass(name: string): string {
  let src = PAGE;
  if (!new RegExp(`^(export )?(default )?function ${name}\\b`, "m").test(src)) {
    const imp = PAGE.match(new RegExp(`import ${name} from "@/([^"]+)"`));
    if (!imp) throw new Error(`cannot find ${name}`);
    src = readFileSync(`src/${imp[1]}.tsx`, "utf8");
  }
  const lines = src.split("\n");
  const start = lines.findIndex(l => new RegExp(`^(export )?(default )?function ${name}\\b`).test(l));
  const ret = lines.findIndex((l, i) => i > start && /^ {2}return \($/.test(l));
  return lines[ret + 1].match(/className="([^"]*)"/)?.[1] ?? "";
}

describe("screens are centred on very wide monitors", () => {
  it("finds the screens at all, so the scan is not silently matching nothing", () => {
    expect(SCREENS.length).toBeGreaterThanOrEqual(20);
  });

  it("a screen whose root has a set width is centred from 2000px", () => {
    const offCentre = SCREENS.filter(s => /\bmax-w-/.test(rootClass(s)) && !rootClass(s).includes(`${WIDE}mx-auto`));
    expect(offCentre).toEqual([]);
  });

  it("every page-plus-side-panel row is centred from 2000px", () => {
    const rows = PAGE.split("\n").filter(l => /className="flex gap-6 items-start/.test(l));
    expect(rows.length).toBeGreaterThanOrEqual(10);
    expect(rows.filter(l => !l.includes(`${WIDE}justify-center`))).toEqual([]);
  });

  // Broadcast has a tab strip over three sub-screens of different widths.
  // Centring only the send form left the tabs and their help line behind on
  // the left; the whole screen moves as one block instead.
  it("Broadcast's tabs stay over its form: the whole screen is one centred block", () => {
    const c = rootClass("BroadcastTab");
    expect(c).toContain(`${WIDE}mx-auto`);
    expect(c).toMatch(new RegExp(`${WIDE.replace(/[[\]]/g, "\\$&")}max-w-`));
  });

  it("nothing moves below 2000px: centring is only ever the wide-screen variant", () => {
    for (const s of SCREENS) {
      const c = rootClass(s);
      expect(c, s).not.toMatch(/(^|\s)(mx-auto|justify-center)(\s|$)/);
    }
  });
});

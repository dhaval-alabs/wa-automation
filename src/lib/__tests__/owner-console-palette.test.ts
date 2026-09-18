// Every colour class in the owner console must exist in the theme.
//
// Tailwind generates CSS only for classes it can resolve. A class naming a
// shade the config does not define is not a fallback and not an error — it
// produces NOTHING, and the element silently inherits whatever its parent had.
//
// `ink` is declared with 400, 600, 900 and 950. So `text-ink-500` and
// `bg-ink-100` look like ordinary muted greys in the source, review as
// perfectly sensible, and render as nothing at all. The first version of the
// Tenants screen used them sixteen times, which is why it looked flat and
// half-finished next to the rest of the product while every test passed.
//
// Scoped to the owner console deliberately. The wider app has around 250 uses
// of undefined ink shades; fixing those changes how existing screens look and
// is a design decision rather than a bug fix, so it is not smuggled in here.
// This holds the new code to the palette and stops the same afternoon repeating.
import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync, statSync } from "fs";
import { join } from "path";

const ROOT = join(__dirname, "../../..");
const CONSOLE_DIR = join(ROOT, "src/app/admin/owner");

// The shades the theme actually defines, read from the config so this test
// cannot drift from it — extending the palette should make the test pass, not
// require editing the test.
function definedShades(): Record<string, Set<string>> {
  const cfg = readFileSync(join(ROOT, "tailwind.config.ts"), "utf8");
  const out: Record<string, Set<string>> = {};
  for (const family of ["brand", "ink"]) {
    const block = cfg.match(new RegExp(`${family}:\\s*\\{([\\s\\S]*?)\\n\\s{8}\\}`));
    if (!block) continue;
    out[family] = new Set(
      [...block[1].matchAll(/^\s*(\w+):/gm)].map(m => m[1]),
    );
  }
  return out;
}

function files(dir: string, acc: string[] = []): string[] {
  for (const e of readdirSync(dir)) {
    const p = join(dir, e);
    if (statSync(p).isDirectory()) files(p, acc);
    else if (/\.tsx?$/.test(e)) acc.push(p);
  }
  return acc;
}

// Strip comments first: the modules here explain the problem by naming the bad
// classes, and a test that flagged its own documentation would be useless.
const stripComments = (src: string) =>
  src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");

const CLASS = /\b(?:text|bg|border|divide|from|to|via|ring|placeholder)-(brand|ink)-(\w+)\b/g;

describe("owner console palette", () => {
  const shades = definedShades();
  const sources = files(CONSOLE_DIR);

  it("the config was parsed — the control", () => {
    // Without this, a failed parse would leave every family empty and the test
    // below would flag everything, or an empty set would flag nothing.
    expect(shades.ink, "ink family not found in tailwind.config.ts").toBeDefined();
    expect(shades.ink.has("400")).toBe(true);
    expect(shades.ink.has("500"), "if ink-500 now exists, this test's premise changed").toBe(false);
    expect(sources.length).toBeGreaterThan(4);
  });

  it("uses no shade the theme does not define", () => {
    const bad: string[] = [];
    for (const f of sources) {
      const src = stripComments(readFileSync(f, "utf8"));
      for (const m of src.matchAll(CLASS)) {
        const [cls, family, shade] = m;
        if (!shades[family]?.has(shade)) bad.push(`${f.slice(ROOT.length + 1)} → ${cls}`);
      }
    }

    expect([...new Set(bad)].sort(), [
      "These classes name a shade the theme does not define:",
      ...[...new Set(bad)].sort().map(b => `  - ${b}`),
      "",
      "Tailwind generates no CSS for them. They are not a lighter grey — they",
      "are nothing, and the text inherits its parent's colour. On screen that",
      "looks like an unfinished design; in review it looks entirely reasonable.",
      "",
      "Defined shades:",
      ...Object.entries(shades).map(([k, v]) => `  ${k}: ${[...v].join(", ")}`),
      "",
      "Either use one of those, or add the shade to tailwind.config.ts — but",
      "note that adding it also changes every existing screen already using it.",
    ].join("\n")).toEqual([]);
  });
});

// A correct escape helper that the loader does not call protects nobody.
//
// widgetescape.test.ts proves escAttr/safeUrl behave. This proves the
// generated widget actually routes every quoted attribute through them, by
// reading the route's source and refusing any `src="` / `href="` that is
// concatenated with something other than an escaping call.
//
// Source-level rather than behavioural because the loader is a JavaScript
// STRING assembled for the browser: there is no module to import and no DOM
// here to run it in. The trade-off is stated plainly — this catches a raw
// concatenation, and it cannot catch an escape that is called but wrong.
// That half is widgetescape.test.ts's job, including the parity block that
// keeps the embedded copy honest.
import { describe, it, expect } from "vitest";
import { readFileSync } from "fs";
import { join } from "path";

const SRC = readFileSync(
  join(process.cwd(), "src/app/api/widget/[siteKey]/loader.js/route.ts"),
  "utf-8",
);

describe("widget loader — every quoted attribute is escaped", () => {
  it("embeds the shared escape source rather than a second copy", () => {
    expect(SRC).toContain("ESC_ATTR_JS");
    expect(SRC).toContain("SAFE_URL_JS");
    expect(SRC).toContain('from "@/lib/widgetescape"');
  });

  it("defines attrUrl before anything interpolates into an attribute", () => {
    const defined = SRC.indexOf("function attrUrl(");
    const firstUse = SRC.indexOf("attrUrl(CFG.icon)");
    expect(defined).toBeGreaterThan(-1);
    expect(firstUse).toBeGreaterThan(defined);
  });

  it("has NO src=/href= built from a bare value", () => {
    // Matches:  src=\"' + <something> ...   and the href= equivalent.
    const concat = /(src|href)=\\"'\s*\+\s*([A-Za-z_$][\w$.]*)\s*\(?/g;
    const offenders: string[] = [];
    for (const m of SRC.matchAll(concat)) {
      const expr = m[2];
      // `mu` is the local that addBot() assigns from attrUrl(...) — checked below.
      if (expr === "attrUrl" || expr === "mu") continue;
      offenders.push(`${m[1]}= built from '${expr}'`);
    }
    expect(offenders).toEqual([]);
  });

  it("the addBot media local is itself escaped", () => {
    // If `mu` stopped being escaped, the exemption above would silently
    // re-open four attributes at once.
    expect(SRC).toContain("var mu=attrUrl(m.mediaUrl);");
    expect(SRC).not.toContain("var mu=esc(m.mediaUrl);");
  });

  it("does not reintroduce the textContent escape in attribute position", () => {
    // esc() is correct for TEXT and is still used there. It must never come
    // back inside a quoted attribute: it does not escape the double quote.
    expect(SRC).not.toMatch(/(src|href)=\\"'\s*\+\s*esc\(/);
  });
});

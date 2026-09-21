// _shell.tsx says it out loud: "Only sections that exist. A nav item leading to
// a page that says 'coming soon' is worse than no nav item."
//
// That is a rule nothing enforced. This enforces it in both directions, because
// the two failures are different and both are easy:
//
//   • a nav link with no page → a 404 from the owner's own sidebar
//   • a page with no nav link → built, shipped, and unreachable, which is how
//     the audit log sat unused for three days after it was written
import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync, existsSync, statSync } from "fs";
import { join } from "path";

const OWNER_DIR = join(__dirname, "../../app/admin/owner");
const shell = readFileSync(join(OWNER_DIR, "_shell.tsx"), "utf8");

const navHrefs = (): string[] =>
  [...shell.matchAll(/href:\s*"(\/admin\/owner[^"]*)"/g)].map(m => m[1]);

const pageDirs = (): string[] =>
  readdirSync(OWNER_DIR)
    .filter(d => !d.startsWith("_") && statSync(join(OWNER_DIR, d)).isDirectory())
    .filter(d => existsSync(join(OWNER_DIR, d, "page.tsx")));

describe("the owner sidebar", () => {
  it("found the nav and the pages — the control", () => {
    // Without this a broken regex would make both assertions below vacuous.
    expect(navHrefs().length).toBeGreaterThanOrEqual(4);
    expect(pageDirs().length).toBeGreaterThanOrEqual(3);
  });

  it("links only to pages that exist", () => {
    const broken = navHrefs().filter(href => {
      if (href === "/admin/owner") return !existsSync(join(OWNER_DIR, "page.tsx"));
      return !existsSync(join(OWNER_DIR, href.replace("/admin/owner/", ""), "page.tsx"));
    });
    expect(broken, `nav links with no page: ${broken.join(", ")}`).toEqual([]);
  });

  it("links to every page that exists", () => {
    const linked = new Set(navHrefs());
    const orphans = pageDirs().filter(d => !linked.has(`/admin/owner/${d}`));
    expect(orphans, `pages with no nav link — built and unreachable: ${orphans.join(", ")}`).toEqual([]);
  });
});

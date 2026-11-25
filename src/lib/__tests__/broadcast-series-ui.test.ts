// The broadcast composer can put a broadcast into a shared History entry (a
// series, 0113), like the fee reminders, so repeated sends are one row in
// History instead of one row each.
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";

const read = (p: string) => readFileSync(`${process.cwd()}/${p}`, "utf8");
const page = read("src/app/admin/page.tsx");

describe("choosing a History entry in the composer", () => {
  it("sends the series only when one is chosen, so ordinary broadcasts stay their own entry", () => {
    expect(page).toContain('...(seriesKey ? { series: seriesKey } : {}),');
    expect(page).toContain('<option value="">Its own entry in History</option>');
  });
  it("a new name becomes a valid series key (lowercase letters, digits, dashes, 60 at most)", () => {
    const slug = (v: string) => v.toLowerCase().trim().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60);
    expect(page).toContain('const seriesSlug = (v: string) => v.toLowerCase().trim().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60);');
    expect(slug("  Product Launch: Dec! ")).toBe("product-launch-dec");
    expect(slug("x".repeat(80))).toHaveLength(60);
    expect(/^[a-z0-9][a-z0-9-]{0,59}$/.test(slug("Webinar 2027 promo"))).toBe(true);
  });
  it("the send confirmation says which entry, and an empty new name stops the send", () => {
    expect(page).toContain('{ label: "History", value: `added to the "${seriesKey}" entry` }');
    expect(page).toContain('if (seriesPick === "__new" && !seriesKey) { setError(');
  });
});

describe("the list of existing entries", () => {
  it("is the signed-in business's own, filtered explicitly", () => {
    const route = read("src/app/api/admin/broadcast/series/route.ts");
    expect(route).toContain('.eq("tenant_id", tenantId).not("series", "is", null)');
    expect(route).toContain("if (!(await requireAdmin()))");
  });
});

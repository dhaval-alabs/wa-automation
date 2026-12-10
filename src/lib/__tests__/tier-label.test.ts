// WhatsApp's per-number limit must read as a plain amount. The panel showed
// Meta's raw code "TIER_2K" because its own label list had no 2K entry and fell
// back to the code (10 Dec).
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { tierLabel } from "../tierlabel";
import { TIER_TO_DAILY } from "../quota";

describe("tierLabel", () => {
  it("says how many people a day, from the server's number", () => {
    expect(tierLabel("TIER_2K", 2000)).toBe("2,000 people a day");
    expect(tierLabel("TIER_250", 250)).toBe("250 people a day");
    expect(tierLabel("TIER_100K", 100000)).toBe("100,000 people a day");
  });
  it("says there is no limit for the unlimited tier", () => {
    expect(tierLabel("TIER_UNLIMITED", 1_000_000)).toBe("No limit");
  });
  it("never shows a raw code, even for a tier we don't know yet", () => {
    expect(tierLabel("TIER_5K", null)).toBe("not shared");
    expect(tierLabel(null, null)).toBe("not shared");
  });
  it("has a plain label for every tier the server knows", () => {
    for (const [code, n] of Object.entries(TIER_TO_DAILY)) {
      expect(tierLabel(code, n)).not.toMatch(/TIER_/);
    }
  });
});

describe("Broadcast panel", () => {
  const page = readFileSync(`${process.cwd()}/src/app/admin/page.tsx`, "utf8");
  it("labels the tier through tierLabel, never the raw code", () => {
    expect(page).toContain("tierLabel(limits.tier, limits.metaTierCap)");
    expect(page).not.toContain("?? limits.tier)");
    expect(page).not.toContain("const TIER_LABELS");
  });
});

// Country flags for leads outside India (13 Nov): Live Chat, Contacts,
// LeadSquared (Country field + timeline) and the fee-reminder sheet.
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { countryOfPhone, countryOfIso, foreignCountry, LSQ_COUNTRIES } from "../country";

describe("country of a number", () => {
  it("reads the calling code, longest first, and tells +1 and +7 apart", () => {
    expect(countryOfPhone("14155550123")?.iso).toBe("US");
    expect(countryOfPhone("14165550123")?.iso).toBe("CA");
    expect(countryOfPhone("18765550123")?.iso).toBe("JM");
    expect(countryOfPhone("447700900123")?.iso).toBe("GB");
    expect(countryOfPhone("971501234567")?.iso).toBe("AE");
    expect(countryOfPhone("77012345678")?.iso).toBe("KZ");
    expect(countryOfPhone("79161234567")?.iso).toBe("RU");
    expect(countryOfPhone("14155550123")?.flag).toBe("🇺🇸");
  });
  it("is nothing for a non-number, and India is not 'abroad'", () => {
    expect(countryOfPhone("web:1234")).toBeNull();
    expect(countryOfPhone("17890")).toBeNull();
    expect(foreignCountry("919876500001")).toBeNull();
    expect(foreignCountry(null, "IN")).toBeNull();
    expect(foreignCountry(null, "DE")?.name).toBe("Germany");
  });
  it("only ever writes an option LeadSquared's Country dropdown has", () => {
    for (const iso of ["US", "CA", "GB", "AE", "AU", "SG", "MY", "DE", "KR", "RU", "VN", "CI", "CZ", "BS"]) {
      const lsq = countryOfIso(iso)?.lsq;
      expect(lsq, iso).toBeTruthy();
      expect(LSQ_COUNTRIES, iso).toContain(lsq);
    }
  });
});

describe("a bare 10-digit number", () => {
  it("is Indian, not read as another country's code (9016048785 is not Turkey)", () => {
    expect(countryOfPhone("9016048785")).toBeNull();
    expect(foreignCountry("9016048785")).toBeNull();
    expect(countryOfPhone("+9016048785")?.iso).toBe("TR");
  });
});

describe("wired in", () => {
  const read = (p: string) => readFileSync(`${process.cwd()}/${p}`, "utf8");
  it("LeadSquared: fills Country only when empty, and flags the timeline", () => {
    const lsq = read("src/lib/leadsquared.ts");
    expect(lsq).toMatch(/if \(held && held !== "-"\) return;\s*await setLeadField\(leadId, "mx_Country", c\.lsq\)/);
    expect(lsq.match(/setLeadCountry\(leadId, p\.phone\)/g)?.length).toBe(2);
    expect(lsq).toContain("`⬅️ Lead${abroad ? ` ${abroad.flag} ${abroad.name}` : \"\"}");
  });
  it("Live Chat and Contacts show the flag; web chat stores the visitor's country", () => {
    const page = read("src/app/admin/page.tsx");
    expect(page.match(/<CountryFlag /g)?.length).toBeGreaterThanOrEqual(4);
    expect(read("src/app/api/widget/message/route.ts")).toContain('req.headers.get("x-vercel-ip-country")');
  });
  it("the fee-reminder sheet marks a student abroad", () => {
    const src = read("scripts/google-sheets/fee-reminders.gs");
    const fn = new Function(`${src.slice(src.indexOf("var ABROAD"), src.indexOf("/** Why a number"))}; return abroad_;`)() as (p: string) => string;
    expect(fn("14155550123")).toBe("🇺🇸 United States / Canada");
    expect(fn("919876500001")).toBe("");
  });
});

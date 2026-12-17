import { describe, it, expect, afterEach } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  withCountryCode, localToIso, fmtIn, tzLabel, parseLocale, validateLocale, uaeMarketingHoursNote, LOCALE_DEFAULT,
} from "../businesslocale";
import { BUSINESS_TZ, hourIn, setBusinessTzResolver } from "../businessclock";
import { isOutsideWorkingHours, AWAY_DEFAULT } from "../messaging-settings";
import { normalisePhone } from "../csv-import";

afterEach(() => setBusinessTzResolver(() => null));

describe("numbers typed without a country code", () => {
  it("India works exactly as before", () => {
    expect(withCountryCode("98765 43210", "91")).toBe("919876543210");
    expect(withCountryCode("09876543210", "91")).toBe("919876543210");
    expect(withCountryCode("+91 98765 43210", "91")).toBe("919876543210");
    expect(withCountryCode("0919876543210", "91")).toBe("919876543210");
    expect(normalisePhone("9876543210")).toBe("919876543210");
  });

  it("UAE local formats become +971", () => {
    expect(withCountryCode("050 123 4567", "971")).toBe("971501234567");
    expect(withCountryCode("50 123 4567", "971")).toBe("971501234567");
    expect(withCountryCode("+971 50 123 4567", "971")).toBe("971501234567");
    expect(withCountryCode("00971501234567", "971")).toBe("971501234567");
    expect(normalisePhone("0501234567", "971")).toBe("971501234567");
  });

  it("a number that already has another country's code is left alone", () => {
    expect(withCountryCode("919876543210", "971")).toBe("919876543210");
    expect(withCountryCode("+966 55 123 4567", "971")).toBe("966551234567");
    expect(withCountryCode("", "971")).toBe("");
  });
});

describe("times typed on the screens", () => {
  it("10 AM is 10 AM in the business's own zone", () => {
    expect(localToIso("2026-12-20T10:00", "Asia/Kolkata")).toBe("2026-12-20T04:30:00.000Z");
    expect(localToIso("2026-12-20T10:00", "Asia/Dubai")).toBe("2026-12-20T06:00:00.000Z");
    expect(localToIso("2026-12-20 10:00", "Asia/Dubai")).toBeNull();
    expect(localToIso("2026-12-20T10:00", "Not/AZone")).toBeNull();
  });
  it("and is shown back the same way", () => {
    expect(fmtIn("2026-12-20T06:00:00.000Z", "Asia/Dubai")).toMatch(/10:00/);
    expect(fmtIn("2026-12-20T06:00:00.000Z", "Asia/Kolkata")).toMatch(/11:30/);
    expect(tzLabel("Asia/Kolkata")).toBe("IST");
    expect(tzLabel("Asia/Dubai")).toBe("UAE time");
  });
});

describe("the setting", () => {
  it("nothing chosen, or anything broken, is India", () => {
    expect(parseLocale(undefined)).toEqual(LOCALE_DEFAULT);
    expect(parseLocale({ timeZone: "Mars/Base", countryCode: "abc" })).toEqual(LOCALE_DEFAULT);
    expect(parseLocale({ timeZone: "Asia/Dubai", countryCode: "+971" })).toEqual({ timeZone: "Asia/Dubai", countryCode: "971" });
  });
  it("saving checks both", () => {
    expect(validateLocale({ timeZone: "Asia/Dubai", countryCode: "971" }).ok).toBe(true);
    expect(validateLocale({ timeZone: "Dubai", countryCode: "971" }).ok).toBe(false);
    expect(validateLocale({ timeZone: "Asia/Dubai", countryCode: "0" }).ok).toBe(false);
    expect(validateLocale({ timeZone: "Asia/Dubai", countryCode: "12345" }).ok).toBe(false);
  });
});

describe("the server clock follows the business", () => {
  const at = new Date("2026-12-20T05:00:00.000Z");   // 10:30 IST, 09:00 Dubai
  it("India when nothing is chosen; the business's zone when it is", () => {
    expect(BUSINESS_TZ()).toBe("Asia/Kolkata");
    expect(hourIn(at)).toBe(10);
    setBusinessTzResolver(() => "Asia/Dubai");
    expect(BUSINESS_TZ()).toBe("Asia/Dubai");
    expect(hourIn(at)).toBe(9);
  });
  it("a broken resolver falls back to India instead of throwing", () => {
    setBusinessTzResolver(() => { throw new Error("boom"); });
    expect(BUSINESS_TZ()).toBe("Asia/Kolkata");
  });
  it("away hours are the business's own", () => {
    const away = { ...AWAY_DEFAULT, enabled: true, startHour: 10, endHour: 19 };
    expect(isOutsideWorkingHours(away, at)).toBe(false);        // 10:30 IST
    setBusinessTzResolver(() => "Asia/Dubai");
    expect(isOutsideWorkingHours(away, at)).toBe(true);         // 09:00 Dubai, before 10
  });
});

describe("UAE marketing hours: a warning, never a block", () => {
  const uae = { timeZone: "Asia/Dubai", countryCode: "971" };
  it("only for a UAE business's promotional message", () => {
    const night = new Date("2026-12-20T17:00:00.000Z");   // 21:00 Dubai
    expect(uaeMarketingHoursNote({ locale: uae, marketing: true, startIso: null, window: null, now: night })).toMatch(/9 AM to 6 PM/);
    expect(uaeMarketingHoursNote({ locale: uae, marketing: false, startIso: null, window: null, now: night })).toBeNull();
    expect(uaeMarketingHoursNote({ locale: LOCALE_DEFAULT, marketing: true, startIso: null, window: null, now: night })).toBeNull();
  });
  it("checks the scheduled start, or the daily window when paced", () => {
    expect(uaeMarketingHoursNote({ locale: uae, marketing: true, startIso: "2026-12-20T06:00:00.000Z", window: null })).toBeNull();     // 10:00 Dubai
    expect(uaeMarketingHoursNote({ locale: uae, marketing: true, startIso: "2026-12-20T15:00:00.000Z", window: null })).not.toBeNull(); // 19:00
    expect(uaeMarketingHoursNote({ locale: uae, marketing: true, startIso: null, window: { start: 9, end: 18 } })).toBeNull();
    expect(uaeMarketingHoursNote({ locale: uae, marketing: true, startIso: null, window: { start: 10, end: 20 } })).not.toBeNull();
  });
});

describe("wiring", () => {
  const read = (p: string) => readFileSync(join(process.cwd(), p), "utf8");
  it("every business entry loads its time zone first", () => {
    const src = read("src/lib/tenantcontext.ts");
    expect(src).toMatch(/const fn = async \(\) => \{ await primeBusinessLocale\(\); return work\(\); \};/);
  });
  it("no screen still assumes India time", () => {
    const page = read("src/app/admin/page.tsx");
    expect(page).not.toMatch(/fmtIst\(|istToIso\(|\(IST\)| IST<\/option>|IST, 24h/);
  });
  it("only an admin can change it", () => {
    const src = read("src/app/api/admin/locale/route.ts");
    const post = src.slice(src.indexOf("export const POST"));
    expect(post.indexOf("await requireRoleAdmin()")).toBeLessThan(post.indexOf("req.json()"));
  });
});

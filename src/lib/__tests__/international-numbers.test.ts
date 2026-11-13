// Numbers from outside India (13 Nov): the fee-reminder sheet skipped a +1
// student, and the chatbot's phone question refused any non-Indian number.
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { internationalMobile, tenDigitMobile } from "../flowengine";

describe("the chatbot's phone question", () => {
  it("accepts a number from another country written with its code", () => {
    expect(internationalMobile("+1 415 555 0123")).toBe("14155550123");
    expect(internationalMobile("0044 7700 900123")).toBe("447700900123");
    expect(internationalMobile("+971 50 123 4567")).toBe("971501234567");
  });
  it("still needs the + or 00, and still rejects a fake Indian number", () => {
    expect(internationalMobile("4155550123")).toBeNull();
    expect(internationalMobile("+91 12345 67890")).toBeNull();
    expect(internationalMobile("+12 34")).toBeNull();
  });
  it("Indian numbers work exactly as before", () => {
    expect(tenDigitMobile("+91 98765 00001")).toBe("9876500001");
    expect(internationalMobile("+91 98765 00001")).toBe("919876500001");
  });
});

describe("the fee-reminder sheet script", () => {
  const src = readFileSync(`${process.cwd()}/scripts/google-sheets/fee-reminders.gs`, "utf8");
  const code = src.slice(src.indexOf("function waNumber_"), src.indexOf("/** Why a number"));
  const waNumber_ = new Function(`${code}; return waNumber_;`)() as (raw: string) => string;

  it("sends to other countries, with or without the + that Sheets drops", () => {
    expect(waNumber_("+1 415 555 0123")).toBe("14155550123");
    expect(waNumber_("14155550123")).toBe("14155550123");
    expect(waNumber_("+44 7700 900123")).toBe("447700900123");
  });
  it("Indian numbers work exactly as before", () => {
    for (const x of ["9876500001", "09876500001", "+91 98765 00001", "919876500001"]) expect(waNumber_(x), x).toBe("919876500001");
  });
  it("refuses a 10-digit number that cannot be Indian, instead of guessing a country", () => {
    expect(waNumber_("4155550123")).toBe("");
    expect(src).toContain("add the country code, e.g. +1 for the US");
  });
});

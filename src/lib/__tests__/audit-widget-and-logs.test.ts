// Backend audit, 9 Dec 2026 (WABA-018, WABA-033).
//
// WABA-018: the public widget called .trim() on whatever JSON it was sent, so a
// number or an object in siteKey / visitorId / text / name was a 500 instead of
// a 400. WABA-033: two log lines carried a full phone number; every other log
// line keeps the last four digits.
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";

const read = (p: string) => readFileSync(`${process.cwd()}/${p}`, "utf8");

describe("widget fields are read as strings (WABA-018)", () => {
  const w = read("src/app/api/widget/message/route.ts");
  it("no field is trimmed straight off the parsed body", () => {
    expect(w).not.toMatch(/\(body\.(siteKey|visitorId|text|name) \?\? ""\)\.trim\(\)/);
  });
});

describe("no full phone numbers in logs (WABA-033)", () => {
  it("the contacts API logs the last four digits", () => {
    expect(read("src/app/api/contacts/route.ts")).not.toMatch(/console\.error\("\[contacts\] contact_added failed", phone,/);
  });
  it("the LeadSquared webhook logs the last four digits", () => {
    const l = read("src/app/api/webhooks/leadsquared/route.ts");
    expect(l).not.toMatch(/tag: "lsq_webhook", event: ev\.event, phone: r\.phone,/);
  });
});

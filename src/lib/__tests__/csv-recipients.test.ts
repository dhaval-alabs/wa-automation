// "Upload a list" on the broadcast screen (3 Dec): a non-technical sender picks
// a spreadsheet saved as CSV instead of pasting "phone, name" lines by hand.
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { csvToRecipients } from "../csvrecipients";

describe("reading a list someone exported from a spreadsheet", () => {
  it("finds the phone and the name whatever the column order, and skips the header", () => {
    const r = csvToRecipients("Name,Mobile,City\nAsha Rao,919876543210,Pune\n\"Ravi K\",+91 98123 45678,Delhi\n");
    expect(r.recipients).toEqual([{ phone: "919876543210", name: "Asha Rao" }, { phone: "919812345678", name: "Ravi K" }]);
    expect(r.text).toBe("919876543210, Asha Rao\n919812345678, Ravi K");
  });
  it("reads semicolon and tab separated files too", () => {
    expect(csvToRecipients("919876543210;Asha\n919812345678\tRavi").recipients.map(x => x.name)).toEqual(["Asha", "Ravi"]);
  });
  it("leaves out a number without its country code, and says how many", () => {
    const r = csvToRecipients("9876543210,Asha\n919812345678,Ravi");
    expect(r.recipients.map(x => x.phone)).toEqual(["919812345678"]);
    expect(r.noCountryCode).toBe(1);
  });
  it("lists each number once, and counts rows with no number", () => {
    const r = csvToRecipients("919876543210,Asha\n919876543210,Asha again\nno number here,x");
    expect(r.recipients).toHaveLength(1);
    expect(r.duplicates).toBe(1);
    expect(r.noNumber).toBe(1);
  });
  it("a name is optional", () => {
    expect(csvToRecipients("919876543210").recipients).toEqual([{ phone: "919876543210", name: "" }]);
  });
});

describe("the broadcast screen", () => {
  const page = readFileSync(`${process.cwd()}/src/app/admin/page.tsx`, "utf8");
  it("offers upload, plain-word steps, and starts on a saved list, not everyone", () => {
    expect(page).toContain("csvToRecipients(");
    expect(page).toContain('accept=".csv,.txt,text/csv"');
    expect(page).toContain('useState<"all" | "tag" | "attribute" | "batch" | "recipients">("batch")');
    expect(page).toContain("1 · Who gets this message");
    expect(page).toContain("2 · What to send");
    expect(page).toContain("3 · When to send");
    expect(page).toContain("More options");
  });
});

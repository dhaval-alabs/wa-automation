// Reading the defaulters sheet the way the team actually keeps it.
//
// Rows come from "Default Details for WA" (read 2026-10-26): 10-digit phones
// with no country code, names with stray spaces, dates as "12 Oct, 2026" text,
// amounts in whole rupees. A row that cannot be read safely is reported, never
// guessed at — a wrong phone sends a fee reminder to a stranger, a wrong amount
// asks a student for money they do not owe.
import { describe, it, expect } from "vitest";
import { parseFeeRows, FEE_COLUMNS, MINDBIRD_COLUMNS } from "../fees/rows";

const HEADER = [...FEE_COLUMNS];
const row = (over: Partial<Record<(typeof FEE_COLUMNS)[number], string>> = {}) => {
  const base: Record<string, string> = {
    "Student Name": "Asha Verma", "Mobile Number": "9876500001", "Email Address": "asha.verma@example.com",
    "Installment Due Date": "12 Oct, 2026", "Installment Amount": "19080", "Installment ID": "29843",
  };
  return HEADER.map(h => over[h as keyof typeof over] ?? base[h]);
};

describe("parseFeeRows", () => {
  it("parses the sheet as the team keeps it", () => {
    const { installments, problems } = parseFeeRows([HEADER, row()]);
    expect(problems).toEqual([]);
    expect(installments).toEqual([{
      externalId: "29843", studentName: "Asha Verma", phone: "919876500001", email: "asha.verma@example.com",
      dueDate: "2026-10-12", amountDuePaise: 1908000, sheetRow: 2,
    }]);
  });

  it("tidies names", () => {
    const { installments } = parseFeeRows([HEADER,
      row({ "Student Name": " Rohit", "Installment ID": "1" }),
      row({ "Student Name": "Yash Yadav ", "Installment ID": "2" }),
      row({ "Student Name": "PREET  RAJPUT", "Installment ID": "3" }),
    ]);
    expect(installments.map(i => i.studentName)).toEqual(["Rohit", "Yash Yadav", "PREET RAJPUT"]);
  });

  it("normalises phones or refuses them", () => {
    const ok = ["+91 98765 00001", "09876500001", "98765-00001"];
    const { installments } = parseFeeRows([HEADER, ...ok.map((p, i) => row({ "Mobile Number": p, "Installment ID": String(i) }))]);
    expect(installments.map(i => i.phone)).toEqual(["919876500001", "919876500001", "919876500001"]);

    for (const bad of ["987650000", "447700900123"]) {
      const r = parseFeeRows([HEADER, row({ "Mobile Number": bad })]);
      expect(r.installments, bad).toEqual([]);
      expect(r.problems[0].reason, bad).toMatch(/phone/i);
      expect(r.problems[0].externalId).toBe("29843");
    }
  });

  it("parses amounts or refuses them", () => {
    const amount = (a: string) => parseFeeRows([HEADER, row({ "Installment Amount": a })]);
    expect(amount("19,080").installments[0].amountDuePaise).toBe(1908000);
    expect(amount("₹19080").installments[0].amountDuePaise).toBe(1908000);
    expect(amount("19080.50").installments[0].amountDuePaise).toBe(1908050);
    for (const bad of ["", "0", "-5", "abc"]) {
      const r = amount(bad);
      expect(r.installments, bad).toEqual([]);
      expect(r.problems[0].reason, bad).toMatch(/amount/i);
    }
  });

  it("refuses a bad date", () => {
    for (const bad of ["31 Feb, 2026", "tomorrow"]) {
      const r = parseFeeRows([HEADER, row({ "Installment Due Date": bad })]);
      expect(r.installments, bad).toEqual([]);
      expect(r.problems[0].reason, bad).toMatch(/date/i);
    }
    expect(parseFeeRows([HEADER, row({ "Installment Due Date": "5 Nov 2026" })]).installments[0].dueDate).toBe("2026-11-05");
  });

  it("finds columns by header, in any order, ignoring extra columns", () => {
    const header = ["Notes", "installment id", "Student Name ", ...MINDBIRD_COLUMNS, "Installment Amount", "Mobile Number", "Email Address", "Installment Due Date"];
    const values = ["call later", "29843", "Asha Verma", "₹0", "₹19,080", "Unpaid", "", "", "", "19080", "9876500001", "asha.verma@example.com", "12 Oct, 2026"];
    const { installments, problems } = parseFeeRows([header, values]);
    expect(problems).toEqual([]);
    expect(installments[0]).toMatchObject({ externalId: "29843", phone: "919876500001", amountDuePaise: 1908000, dueDate: "2026-10-12" });
  });

  it("reports a missing required column once", () => {
    const header = HEADER.filter(h => h !== "Installment ID");
    const r = parseFeeRows([header, row().slice(0, 5), row().slice(0, 5)]);
    expect(r.installments).toEqual([]);
    expect(r.problems).toHaveLength(1);
    expect(r.problems[0]).toMatchObject({ sheetRow: 1, externalId: null });
    expect(r.problems[0].reason).toMatch(/Installment ID/);
  });

  it("skips blank rows silently and flags a repeated Installment ID", () => {
    const r = parseFeeRows([HEADER, row(), ["", "", "", "", "", ""], [], row({ "Student Name": "Someone Else" })]);
    expect(r.installments).toHaveLength(1);
    expect(r.problems).toEqual([{ sheetRow: 5, externalId: "29843", reason: "duplicate Installment ID" }]);
  });
});

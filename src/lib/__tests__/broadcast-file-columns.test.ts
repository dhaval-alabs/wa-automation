// A blank filled from a column of the file uploaded for this broadcast (11 Dec 2026).
//
// The sender decides the data: each column of their own file (a join link, a
// date, an amount) can fill a blank, and each person gets the value in their
// own row. Someone whose cell is empty is left out and counted before the send,
// never sent an empty blank or the raw placeholder.
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { csvColumns } from "../csvrecipients";
import { fileToken, fileTokenColumn, hasFileTokens, fillFromFile } from "../detailtokens";
import { fillNamePlaceholder } from "../convbroadcasts";

describe("reading the columns of an uploaded file", () => {
  const csv = [
    "Name,Mobile,Join link,Session",
    "Asha Rao,919876543210,https://zoom.example/w/1?tk=a,\"Sun, 13 Dec, 8 PM\"",
    "\"Ravi K\",+91 98123 45678,,\"Sun, 13 Dec, 8 PM\"",
  ].join("\n");

  it("lists the file's own column names, without the phone column", () => {
    expect(csvColumns(csv).columns).toEqual(["Name", "Join link", "Session"]);
  });
  it("keeps each number's values, commas inside quotes included", () => {
    const f = csvColumns(csv);
    expect(f.byPhone["919876543210"]).toEqual({ Name: "Asha Rao", "Join link": "https://zoom.example/w/1?tk=a", Session: "Sun, 13 Dec, 8 PM" });
    expect(f.byPhone["919812345678"]).toEqual({ Name: "Ravi K", "Join link": "", Session: "Sun, 13 Dec, 8 PM" });
  });
  it("has no columns when the file has no header row", () => {
    expect(csvColumns("919876543210,Asha,https://x.example").columns).toEqual([]);
  });
  it("names a blank header, tells repeated names apart, and drops braces", () => {
    const f = csvColumns("Phone,,Link,Link,{Amount}\n919876543210,a,b,c,d");
    expect(f.columns).toEqual(["Column 2", "Link", "Link (4)", "Amount"]);
  });
  it("leaves out a column with no value in any row", () => {
    expect(csvColumns("Phone,Name,Empty\n919876543210,Asha,\n919812345678,Ravi,").columns).toEqual(["Name"]);
  });
  it("keeps the first row of a repeated number, like the list does", () => {
    expect(csvColumns("Phone,Link\n919876543210,first\n919876543210,second").byPhone["919876543210"]).toEqual({ Link: "first" });
  });
});

describe("a blank that is a column of the file", () => {
  it("is spelled {{file.<column>}} and read back", () => {
    expect(fileToken("Join link")).toBe("{{file.Join link}}");
    expect(fileTokenColumn("{{file.Join link}}")).toBe("Join link");
    expect(fileTokenColumn("{{contact.attr.mc_join_url}}")).toBeNull();
    expect(fileTokenColumn("plain text")).toBeNull();
    expect(hasFileTokens(["{name}", "{{file.Join link}}"])).toBe(true);
    expect(hasFileTokens(["{name}", "Sunday"])).toBe(false);
  });
  it("fills each person's own value, tidied for WhatsApp", () => {
    const r = fillFromFile(["{name}", "{{file.Session}}", "{{file.Join link}}"], { Session: "Sun,\n13  Dec", "Join link": "https://zoom.example/w/1" });
    expect(r).toEqual({ values: ["{name}", "Sun, 13 Dec", "https://zoom.example/w/1"], missing: [] });
  });
  it("says which columns a person has no value in", () => {
    expect(fillFromFile(["{{file.Join link}}", "{{file.Amount}}"], { "Join link": " " }).missing).toEqual(["Join link", "Amount"]);
    expect(fillFromFile(["{{file.Join link}}"], undefined).missing).toEqual(["Join link"]);
  });
});

describe("a past broadcast in the chat thread", () => {
  it("shows … for a value that came from the file", () => {
    expect(fillNamePlaceholder(["{name}", "{{file.Join link}}"], "Asha Rao")).toEqual(["Asha", "…"]);
  });
});

describe("the broadcast screen", () => {
  const page = readFileSync(`${process.cwd()}/src/app/admin/page.tsx`, "utf8");
  it("keeps the uploaded file's columns", () => {
    expect(page).toContain("const cols = csvColumns(raw);");
    expect(page).toContain("setFileCols(cols);");
  });
  it("offers a column of the file for each blank, with how many have a value and an example", () => {
    expect(page).toContain("From a column in my file");
    expect(page).toMatch(/fileStats\[c\]/);
  });
  it("sends each person their own values and leaves out, visibly, whoever has an empty cell", () => {
    expect(page).toMatch(/fillFromFile\(varsArr, fileCols\?\.byPhone\[/);
    expect(page).toContain('label: "Left out"');
  });
  it("refuses a column blank without an uploaded list", () => {
    expect(page).toContain("A blank uses a column from your file");
  });
});

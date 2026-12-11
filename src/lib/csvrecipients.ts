// A list of people from a spreadsheet saved as CSV, for "Upload a list" on the
// broadcast screen. Finds the phone and the name whatever the column order.
//
// A number without its country code is left out and counted, never guessed:
// "9876543210" could be India or anywhere else, and a wrong guess messages a
// stranger (the Handle Hub links went to nobody for exactly this reason).

import { parseDelimited } from "./csv-import";

export interface CsvRecipients {
  recipients: { phone: string; name: string }[];
  /** The same list as "phone, name" lines, what the paste box holds. */
  text: string;
  noCountryCode: number;
  noNumber: number;
  duplicates: number;
}

const cells = (line: string): string[] =>
  line.split(/[,;\t]/).map(c => c.trim().replace(/^"(.*)"$/, "$1").trim());

export function csvToRecipients(csv: string): CsvRecipients {
  const out: { phone: string; name: string }[] = [];
  const seen = new Set<string>();
  let noCountryCode = 0, noNumber = 0, duplicates = 0;
  const lines = String(csv ?? "").split(/\r?\n/).filter(l => l.trim());
  lines.forEach((line, i) => {
    const row = cells(line);
    const phoneIdx = row.findIndex(c => /^\+?[\d\s()-]+$/.test(c) && c.replace(/\D/g, "").length >= 10);
    if (phoneIdx < 0) { if (i > 0) noNumber++; return; }      // the first row without a number is the header
    const digits = row[phoneIdx].replace(/\D/g, "");
    if (digits.length < 11 || digits.length > 15) { noCountryCode++; return; }
    if (seen.has(digits)) { duplicates++; return; }
    seen.add(digits);
    const name = row.find((c, j) => j !== phoneIdx && /[A-Za-zऀ-ॿ]/.test(c)) ?? "";
    out.push({ phone: digits, name: name.replace(/,/g, " ").trim() });
  });
  return {
    recipients: out,
    text: out.map(r => (r.name ? `${r.phone}, ${r.name}` : r.phone)).join("\n"),
    noCountryCode, noNumber, duplicates,
  };
}

// ── The file's other columns, to fill a message's blanks (11 Dec 2026) ──────
// The sender decides what goes in each blank by putting it in their file: a
// join link, a date, an amount. Columns are named by the file's first row, so
// a file without a header row has none to offer. Read with a real CSV parser:
// a date like "Sun, 13 Dec" sits in quotes with commas inside.

export interface FileColumns {
  /** The file's own column names, in file order, without the phone column. */
  columns: string[];
  /** Each number's values by column, keyed by the number's digits. */
  byPhone: Record<string, Record<string, string>>;
}

const isPhoneCell = (c: string) => /^\+?[\d\s()-]+$/.test(c.trim()) && c.replace(/\D/g, "").length >= 10;

export function csvColumns(csv: string): FileColumns {
  const none: FileColumns = { columns: [], byPhone: {} };
  const rows = parseDelimited(String(csv ?? ""));
  if (rows.length < 2 || rows[0].some(isPhoneCell)) return none;
  const header = rows[0], data = rows.slice(1);
  // The phone column: whichever holds the most numbers.
  let phoneIdx = -1, best = 0;
  for (let j = 0; j < header.length; j++) {
    const n = data.filter(r => isPhoneCell(r[j] ?? "")).length;
    if (n > best) { best = n; phoneIdx = j; }
  }
  if (phoneIdx < 0) return none;
  // Names as the file spells them; braces would read as a placeholder, so they go.
  const cols: { name: string; j: number }[] = [];
  const used = new Set<string>();
  header.forEach((h, j) => {
    if (j === phoneIdx || !data.some(r => (r[j] ?? "").trim())) return;
    let name = h.replace(/[{}\r\n\t]/g, " ").replace(/\s+/g, " ").trim().slice(0, 60) || `Column ${j + 1}`;
    if (used.has(name.toLowerCase())) name = `${name} (${j + 1})`;
    used.add(name.toLowerCase());
    cols.push({ name, j });
  });
  const byPhone: FileColumns["byPhone"] = {};
  for (const r of data) {
    const cell = r[phoneIdx] ?? "";
    if (!isPhoneCell(cell)) continue;
    const digits = cell.replace(/\D/g, "");
    if (digits.length < 11 || digits.length > 15 || byPhone[digits]) continue;   // same rules as the list above
    byPhone[digits] = Object.fromEntries(cols.map(c => [c.name, (r[c.j] ?? "").trim()]));
  }
  return { columns: cols.map(c => c.name), byPhone };
}


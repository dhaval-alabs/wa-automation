// Turning the defaulters sheet into installments Mindbird can act on.
//
// The sheet is kept by hand ("Default Details for WA": 10-digit phones with no
// country code, names with stray spaces, dates typed as "12 Oct, 2026",
// amounts in whole rupees), so every cell is read defensively. A row that
// cannot be read safely becomes a RowProblem the team can see and fix — never
// a guess. A guessed phone sends a fee reminder to a stranger; a guessed
// amount asks a student for money they do not owe.
//
// Pure: no database, no network. Used by the CSV import and the sheet sync.
import { toWaNumber } from "../leadwelcome";

export const FEE_COLUMNS = [
  "Student Name", "Mobile Number", "Email Address", "Installment Due Date", "Installment Amount", "Installment ID",
] as const;

// The columns Mindbird writes back. Never read as input, and never written
// into the team's own columns above.
export const MINDBIRD_COLUMNS = [
  "Amount Paid", "Remaining", "Status", "Payment Link", "Last Paid On", "Last Reminder Sent",
] as const;

export type FeeRowInput = {
  externalId: string;
  studentName: string;
  phone: string;          // WhatsApp digits, 91XXXXXXXXXX
  email: string | null;
  dueDate: string;        // YYYY-MM-DD
  amountDuePaise: number;
  sheetRow: number;       // 1-based; the header is row 1
};

export type RowProblem = { sheetRow: number; externalId: string | null; reason: string };

type Column = (typeof FEE_COLUMNS)[number];

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];

const norm = (s: string) => s.trim().replace(/\s+/g, " ").toLowerCase();

/** "12 Oct, 2026" → "2026-10-12"; null unless it is a real calendar date. */
function parseDate(text: string): string | null {
  const m = text.trim().match(/^(\d{1,2})\s+([A-Za-z]{3,9})\.?,?\s+(\d{4})$/);
  if (!m) return null;
  const day = Number(m[1]), month = MONTHS.indexOf(m[2].slice(0, 3).toLowerCase()), year = Number(m[3]);
  if (month < 0) return null;
  const d = new Date(Date.UTC(year, month, day));
  // Round-trip, so "31 Feb" is refused rather than rolled into March.
  if (d.getUTCFullYear() !== year || d.getUTCMonth() !== month || d.getUTCDate() !== day) return null;
  return d.toISOString().slice(0, 10);
}

/** "19,080" / "₹19080" / "19080.50" → paise; null unless a positive amount. */
function parseAmount(text: string): number | null {
  const s = text.replace(/[₹,\s]/g, "").replace(/^rs\.?/i, "");
  const m = s.match(/^(\d+)(?:\.(\d{1,2}))?$/);
  if (!m) return null;
  // Integer arithmetic on the digits, so 19080.50 is exactly 1908050.
  const paise = Number(m[1]) * 100 + Number((m[2] ?? "").padEnd(2, "0"));
  return paise > 0 ? paise : null;
}

/** WhatsApp digits for an Indian mobile, or null. Other countries are refused, not guessed. */
function parsePhone(text: string): string | null {
  const d = toWaNumber(text);
  return /^91\d{10}$/.test(d) ? d : null;
}

export function parseFeeRows(rows: string[][]): { installments: FeeRowInput[]; problems: RowProblem[] } {
  const installments: FeeRowInput[] = [];
  const problems: RowProblem[] = [];
  const header = (rows[0] ?? []).map(h => norm(String(h ?? "")));

  const at = new Map<Column, number>();
  for (const col of FEE_COLUMNS) {
    const i = header.indexOf(norm(col));
    if (i >= 0) at.set(col, i);
  }
  const missing = FEE_COLUMNS.filter(c => !at.has(c));
  if (missing.length) {
    problems.push({ sheetRow: 1, externalId: null, reason: `missing column${missing.length > 1 ? "s" : ""}: ${missing.join(", ")}` });
    return { installments, problems };
  }

  const seen = new Set<string>();
  for (let r = 1; r < rows.length; r++) {
    const cells = rows[r] ?? [];
    if (!cells.some(c => String(c ?? "").trim())) continue;   // a blank row is not a problem
    const cell = (c: Column) => String(cells[at.get(c)!] ?? "").trim();
    const sheetRow = r + 1;
    const externalId = cell("Installment ID") || null;
    const fail = (reason: string) => problems.push({ sheetRow, externalId, reason });

    if (!externalId) { fail("missing Installment ID"); continue; }
    if (seen.has(externalId)) { fail("duplicate Installment ID"); continue; }
    seen.add(externalId);

    const phone = parsePhone(cell("Mobile Number"));
    if (!phone) { fail(`phone "${cell("Mobile Number")}" is not a 10-digit Indian mobile number`); continue; }
    const amountDuePaise = parseAmount(cell("Installment Amount"));
    if (amountDuePaise === null) { fail(`amount "${cell("Installment Amount")}" is not a positive amount`); continue; }
    const dueDate = parseDate(cell("Installment Due Date"));
    if (!dueDate) { fail(`due date "${cell("Installment Due Date")}" is not a date like 12 Oct, 2026`); continue; }

    installments.push({
      externalId,
      studentName: cell("Student Name").replace(/\s+/g, " "),
      phone,
      email: cell("Email Address") || null,
      dueDate,
      amountDuePaise,
      sheetRow,
    });
  }
  return { installments, problems };
}

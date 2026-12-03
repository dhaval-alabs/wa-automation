// A list of people from a spreadsheet saved as CSV, for "Upload a list" on the
// broadcast screen. Finds the phone and the name whatever the column order.
//
// A number without its country code is left out and counted, never guessed:
// "9876543210" could be India or anywhere else, and a wrong guess messages a
// stranger (the Handle Hub links went to nobody for exactly this reason).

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

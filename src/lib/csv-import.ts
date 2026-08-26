// CSV import: parsing, column auto-mapping, and phone normalisation.
//
// Extracted from the admin page so the mapping rules are testable — they decide
// which contacts get created and what number they are messaged on, which is not
// something to leave unverified.

// ── CSV upload + auto column mapping ──
export type ImportRow = {
  phone: string; name?: string; email?: string; tags?: string[];
  attributes?: Record<string, string>;
  /** From a "Batch Name"-style column: which batch this row should join. */
  batchName?: string;
  /** True when the export marks the person blocked (User/Course/Payment). */
  blocked?: boolean;
};

// Minimal CSV parser — handles quoted fields and CRLF.
export function parseCsvText(text: string): string[][] {
  const rows: string[][] = [];
  let cur = "", row: string[] = [], inQ = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQ) {
      if (ch === '"') { if (text[i + 1] === '"') { cur += '"'; i++; } else inQ = false; }
      else cur += ch;
    } else if (ch === '"') inQ = true;
    else if (ch === ",") { row.push(cur); cur = ""; }
    else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      row.push(cur); cur = "";
      if (row.some(c => c.trim() !== "")) rows.push(row);
      row = [];
    } else cur += ch;
  }
  row.push(cur);
  if (row.some(c => c.trim() !== "")) rows.push(row);
  return rows;
}

const CSV_COL: Record<string, string[]> = {
  phone: ["phone", "mobile", "mobile number", "mobile_no", "whatsapp", "whatsapp number", "number",
          "contact", "contact number", "phone number", "msisdn",
          // Student-list exports from the LMS
          "student phone", "student mobile", "student number", "student contact"],
  name: ["name", "full name", "fullname", "first name", "contact name", "customer name", "lead name",
         "student name"],
  email: ["email", "e-mail", "email id", "email address", "student email", "student email id"],
  tags: ["tags", "tag", "labels", "label", "groups", "segment"],
  // A column naming the audience this row belongs to. When present the import
  // creates each named batch and puts its rows straight into it, instead of
  // making the operator pick one batch for a whole mixed file.
  batch: ["batch", "batch name", "batch_name", "cohort", "cohort name", "class", "section"],
};

// A 10-digit Indian mobile is what most exports contain, but WhatsApp needs the
// country code — storing the bare 10 digits produces a number Meta cannot route,
// so every send to it fails. Normalise on the way in, and show the result in the
// preview so the operator can see what will actually be stored.
export function normalisePhone(raw: string, defaultCc = "91"): string {
  let d = (raw || "").replace(/\D/g, "");
  if (!d) return "";
  const cc = defaultCc.replace(/\D/g, "") || "91";
  // 0XXXXXXXXXX — a domestic trunk prefix, never part of the international number.
  if (d.length === 11 && d.startsWith("0")) d = d.slice(1);
  if (d.length === 13 && d.startsWith("0" + cc)) d = d.slice(1);
  // Exactly a national number → prepend the country code.
  if (d.length === 10) d = cc + d;
  return d;
}
const looksLikePhone = (s: string) => /^\+?\d[\d\s()-]{7,}$/.test(s.trim());

// Auto-detects the header row and maps columns: known headers → fields, every
// other headed column → a contact attribute. Headerless files fall back to
// positional phone,name,tags.
export function mapCsvRows(cells: string[][], defaultCc = "91"): { rows: ImportRow[]; mapping: string[] } {
  if (!cells.length) return { rows: [], mapping: [] };
  const head = cells[0].map(c => c.trim().toLowerCase());
  const find = (names: string[]) => head.findIndex(h => names.includes(h));
  let pi = find(CSV_COL.phone);
  let ni = find(CSV_COL.name);
  const ei = find(CSV_COL.email);
  let ti = find(CSV_COL.tags);
  const bi = find(CSV_COL.batch);
  const hasHeader = pi >= 0 || ni >= 0 || ei >= 0 || ti >= 0 || bi >= 0 || !looksLikePhone(cells[0][0] ?? "");
  if (pi < 0) pi = 0;
  if (!hasHeader) { if (ni < 0) ni = 1; if (ti < 0) ti = 2; }

  const attrCols: { idx: number; key: string }[] = [];
  if (hasHeader) {
    cells[0].forEach((h, idx) => {
      if (idx !== pi && idx !== ni && idx !== ei && idx !== ti && idx !== bi && h.trim()) attrCols.push({ idx, key: h.trim() });
    });
  }
  const dataRows = hasHeader ? cells.slice(1) : cells;
  // Exports mark people who must not be contacted. Read every such flag we can
  // see rather than only the one this file happens to use.
  const blockedCols = hasHeader
    ? cells[0].map((h, idx) => ({ idx, h: h.trim().toLowerCase() }))
        .filter(x => /blocked/.test(x.h)).map(x => x.idx)
    : [];
  const truthy = (v: string) => /^(true|yes|1|y)$/i.test((v || "").trim());

  const rows: ImportRow[] = dataRows.map(r => {
    const attributes: Record<string, string> = {};
    for (const a of attrCols) { const v = (r[a.idx] ?? "").trim(); if (v) attributes[a.key] = v; }
    const rawPhone = (r[pi] ?? "").trim();
    return {
      // Keep the raw value out of `phone` — what is stored is what gets messaged.
      phone: looksLikePhone(rawPhone) ? normalisePhone(rawPhone, defaultCc) : rawPhone,
      name: ni >= 0 ? (r[ni] ?? "").trim() : "",
      email: ei >= 0 ? ((r[ei] ?? "").trim() || undefined) : undefined,
      tags: ti >= 0 ? (r[ti] ?? "").split(/[;|]/).map(t => t.trim()).filter(Boolean) : [],
      ...(bi >= 0 && (r[bi] ?? "").trim() ? { batchName: (r[bi] ?? "").trim() } : {}),
      ...(blockedCols.some(i => truthy(r[i] ?? "")) ? { blocked: true } : {}),
      ...(Object.keys(attributes).length ? { attributes } : {}),
    };
  }).filter(r => r.phone.length >= 10 && /^\d+$/.test(r.phone));
  const mapping = [
    `phone ← ${hasHeader ? `"${cells[0][pi]?.trim() || "column 1"}"` : "column 1"}`,
    ni >= 0 ? `name ← ${hasHeader ? `"${cells[0][ni]?.trim()}"` : "column 2"}` : null,
    ei >= 0 ? `email ← "${cells[0][ei]?.trim()}"` : null,
    ti >= 0 ? `tags ← ${hasHeader ? `"${cells[0][ti]?.trim()}"` : "column 3"}` : null,
    bi >= 0 ? `batch ← "${cells[0][bi]?.trim()}"` : null,
    ...attrCols.map(a => `attribute "${a.key}"`),
  ].filter(Boolean) as string[];
  return { rows, mapping };
}


// Blanks filled from each person's own details: the pure part (11 Dec 2026).
// No imports, so the broadcast screen (a client component) can use it too; the
// lookups that read contacts live in contactdetails.ts.
//
// Spelled the way automatic rules already spell it (apirules.ts):
//   {{contact.attr.<key>}}  a detail from contacts.attributes
//   {{contact.email}}       their email

export const EMAIL_TOKEN = "{{contact.email}}";
export const detailToken = (key: string): string => `{{contact.attr.${key}}}`;

// Keys can be anything a contact import or a CRM wrote, spaces and dots
// included ("Product Name", "Reg. Mode"), so a key is everything up to "}}".
const TOKEN_SRC = String.raw`\{\{\s*contact\.(email|attr\.([^{}]+?))\s*\}\}`;

/** The detail a blank is, when the whole blank is one detail; else null. */
export function detailTokenKey(v: string): string | null {
  const m = new RegExp(`^${TOKEN_SRC}$`).exec(String(v ?? "").trim());
  return m ? (m[1] === "email" ? "email" : (m[2] ?? "").trim()) : null;
}

export function hasDetailTokens(vars: readonly string[]): boolean {
  return vars.some(v => new RegExp(TOKEN_SRC).test(String(v ?? "")));
}

/** "mc_join_url" → "Join url", as contacts/facets labels details. */
export function detailLabel(key: string): string {
  if (key === "email") return "Email";
  const s = key.replace(/^mc_/, "").replace(/[_.\s]+/g, " ").trim();
  return s ? s[0].toUpperCase() + s.slice(1) : key;
}

// A saved moment ("2026-12-13T14:30:00.000Z") is machine text in a message.
// Only a full timestamp is rewritten, in IST (the business's clock; the
// servers run on UTC); a plain date or anything else goes out as saved.
const STAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})$/;
const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
function readable(v: string): string {
  if (!STAMP.test(v)) return v;
  const t = Date.parse(v);
  if (isNaN(t)) return v;
  const d = new Date(t + 5.5 * 3_600_000);
  const h = d.getUTCHours(), m = d.getUTCMinutes();
  return `${DAYS[d.getUTCDay()]}, ${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}, ${h % 12 || 12}:${String(m).padStart(2, "0")} ${h < 12 ? "AM" : "PM"}`;
}

export interface DetailSource { email?: string | null; attributes?: Record<string, unknown> | null }

// WhatsApp refuses a blank with line breaks, tabs or long runs of spaces
// (#132018); a saved detail is whatever was typed or imported.
const tidy = (s: string) => s.replace(/[\r\n\t]+/g, " ").replace(/ {2,}/g, " ").trim();

/**
 * Pure: fill every detail token from one person's details. `missing` lists each
 * detail they don't have (once each); their values then still hold the token.
 * "{name}" is left for the send, which fills it from the recipient's name.
 * `ifMissing` (test sends only) fills a missing detail with a stand-in instead.
 */
export function fillDetails(vars: readonly string[], person: DetailSource | null, ifMissing?: (key: string) => string): { values: string[]; missing: string[] } {
  const missing: string[] = [];
  const values = vars.map(v => String(v ?? "").replace(new RegExp(TOKEN_SRC, "g"), (whole, kind: string, attr: string | undefined) => {
    const key = kind === "email" ? "email" : String(attr ?? "").trim();
    const raw = key === "email" ? person?.email : person?.attributes?.[key];
    const val = raw === null || raw === undefined || typeof raw === "object" ? "" : readable(tidy(String(raw)));
    if (!val) { if (!missing.includes(key)) missing.push(key); return ifMissing ? ifMissing(key) : whole; }
    return val;
  }));
  return { values, missing };
}

/** The skip reason for a person without some details: "missing their join url". */
export function missingReason(keys: string[]): string {
  return `missing their ${keys.map(k => detailLabel(k).toLowerCase()).join(" or ")}`;
}

// ── A blank filled from a column of the uploaded file (11 Dec 2026) ─────────
// The sender brings the data: "Upload a list" keeps every column of their file
// (csvrecipients.ts csvColumns), and a blank can be one of those columns. The
// broadcast screen fills each person's own value from their row before
// sending; this placeholder must never reach WhatsApp as text, so the send
// skips anyone still holding one (whatsapp.ts) and the API refuses a broadcast
// that can't fill it (broadcast.ts).
const FILE_SRC = String.raw`\{\{\s*file\.([^{}]+?)\s*\}\}`;
export const fileToken = (column: string): string => `{{file.${column}}}`;

/** The column a blank is, when the whole blank is one column; else null. */
export function fileTokenColumn(v: string): string | null {
  const m = new RegExp(`^${FILE_SRC}$`).exec(String(v ?? "").trim());
  return m ? m[1].trim() : null;
}

export function hasFileTokens(vars: readonly string[]): boolean {
  return vars.some(v => new RegExp(FILE_SRC).test(String(v ?? "")));
}

/** Pure: fill every column placeholder from one person's row. `missing` lists each empty column once. */
export function fillFromFile(vars: readonly string[], row: Record<string, string> | null | undefined): { values: string[]; missing: string[] } {
  const missing: string[] = [];
  const values = vars.map(v => String(v ?? "").replace(new RegExp(FILE_SRC, "g"), (whole, col: string) => {
    const c = col.trim();
    // Own values only: a column named "toString" must not read a built-in.
    const val = row && Object.prototype.hasOwnProperty.call(row, c) ? tidy(String(row[c] ?? "")) : "";
    if (!val) { if (!missing.includes(c)) missing.push(c); return whole; }
    return val;
  }));
  return { values, missing };
}

// ── The screen's preview, with real example values (11 Dec 2026) ────────────
// The preview showed "{name}" and "{{contact.attr.…}}", so nobody could see
// what a blank would actually say. It now shows, for each blank, the top
// value of its field in the chosen list (as the send writes it, timestamps in
// IST) or the top value of the file's column, and a real first name. A value
// nobody has reads "(their …)".
//
// The screen shows the FORMAT of personal data, never the data: an example
// phone number or email is masked; links, dates, amounts and text are not.
export function maskPersonal(v: string): string {
  const s = String(v ?? "").trim();
  const digits = s.replace(/\D/g, "");
  if (/^\+?[\d\s()-]+$/.test(s) && digits.length >= 10 && digits.length <= 15) {
    return `${digits.slice(0, 2)}${"X".repeat(digits.length - 6)}${digits.slice(-4)}`;
  }
  const email = /^([^@\s])[^@\s]*@([^@\s]+\.[^@\s]+)$/.exec(s);
  if (email) return `${email[1]}•••@${email[2]}`;
  return s;
}

export interface PreviewPerson { name: string; details: DetailSource | null; fileRow?: Record<string, string> | null }

/** The blanks for the preview: each field's example value (masked), their first name. */
export function previewValues(vars: readonly string[], person: PreviewPerson | null): string[] {
  const first = String(person?.name ?? "").trim().split(/\s+/)[0] || "(their first name)";
  const row = person?.fileRow ?? null;
  const details = person?.details ?? null;
  // Masked before filling, so no value (a detail or a cell) shows in full.
  const masked: DetailSource | null = details && {
    email: details.email ? maskPersonal(String(details.email)) : details.email,
    attributes: Object.fromEntries(Object.entries(details.attributes ?? {}).map(([k, v]) =>
      [k, v === null || v === undefined || typeof v === "object" ? v : maskPersonal(String(v))])),
  };
  return fillDetails(vars, masked, k => `(their ${detailLabel(k).toLowerCase()})`).values
    .map(v => v.replace(new RegExp(FILE_SRC, "g"), (_whole, col: string) => {
      const c = col.trim();
      const val = row && Object.prototype.hasOwnProperty.call(row, c) ? maskPersonal(tidy(String(row[c] ?? ""))) : "";
      return val || `(their ${c})`;
    }).replace(/\{name\}/gi, first));
}

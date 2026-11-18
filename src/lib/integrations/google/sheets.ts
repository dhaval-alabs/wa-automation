// Google Sheets, both ways, on one connection:
//
//  - OUT: every new lead, hand-off or opt-out the business ticks is appended
//    as a row to a tab ("Mindbird leads" unless they name another).
//  - IN: rows added to a tab they name are messaged on WhatsApp — see
//    sheetwatch.ts, which watches the tab from the per-minute job.
//
// The business shares the sheet with Mindbird's service account (auth.ts) as
// an Editor. Every value is written RAW: a lead who types "=IMPORTXML(…)" puts
// that text in the cell, not a formula the sheet would run.
//
// Sheets API v4 facts relied on (developers.google.com/sheets/api/reference/rest):
//   GET  /v4/spreadsheets/{id}?fields=…                       → properties.title, sheets[].properties.title
//   POST /v4/spreadsheets/{id}:batchUpdate {requests:[{addSheet:{properties:{title}}}]}
//   GET  /v4/spreadsheets/{id}/values/{range}                  → values: string[][] (trailing blanks omitted)
//   POST /v4/spreadsheets/{id}/values/{range}:append?valueInputOption=RAW&insertDataOption=INSERT_ROWS
//   POST /v4/spreadsheets/{id}/values:batchUpdate {valueInputOption, data:[{range, values}]}

import { DeliveryError, type OutboundEvent, type OutboundProvider } from "../delivery";
import { channelLabel } from "../../channel-label";
import { BUSINESS_TZ } from "../../businessclock";
import { slug } from "../normalize";
import { googleCall, GoogleApiError } from "./api";
import { googleRobotEmail, NOT_SET_UP } from "./auth";

const API = "https://sheets.googleapis.com/v4/spreadsheets";

export const DEFAULT_LEADS_TAB = "Mindbird leads";
export const STATUS_HEADER = "Mindbird status";
export const LEAD_HEADERS = ["When", "Event", "Name", "Phone", "Channel", "Email", "Message"];

/** The spreadsheet id in a sheet's link (or a bare id); null when there is none. */
export function spreadsheetIdFrom(input: string): string | null {
  const s = (input ?? "").trim();
  const m = s.match(/\/spreadsheets\/d\/([a-zA-Z0-9_-]{20,})/);
  if (m) return m[1];
  return /^[a-zA-Z0-9_-]{25,}$/.test(s) ? s : null;
}

/** A1 range on a named tab. Tab names are quoted, with any ' doubled. */
export const a1 = (tab: string, range: string) => `'${tab.replace(/'/g, "''")}'!${range}`;

/** Column letter for a 0-based index: 0 → A, 25 → Z, 26 → AA. */
export function colLetter(i: number): string {
  let n = i + 1, s = "";
  while (n > 0) { const r = (n - 1) % 26; s = String.fromCharCode(65 + r) + s; n = Math.floor((n - 1) / 26); }
  return s;
}

/** What to tell the business when Google refuses: something they can act on. */
export function accessProblem(err: unknown, what = "this sheet"): string {
  const robot = googleRobotEmail();
  if (err instanceof GoogleApiError) {
    if (err.status === 403) return `Mindbird can't open ${what}. In Google Sheets click Share and add ${robot ?? "Mindbird's Google address"} as an Editor.`;
    if (err.status === 404) return "That sheet doesn't exist, or the link is wrong. Copy the link from your browser's address bar while the sheet is open.";
    return err.message;
  }
  return err instanceof Error ? err.message : String(err);
}

const enc = encodeURIComponent;

export async function sheetMeta(id: string): Promise<{ title: string; tabs: string[] }> {
  const d = await googleCall("GET", `${API}/${enc(id)}?fields=${enc("properties.title,sheets.properties.title")}`);
  const title = String((d.properties as { title?: unknown } | undefined)?.title ?? "");
  const tabs = ((d.sheets as { properties?: { title?: unknown } }[] | undefined) ?? []).map(s => String(s.properties?.title ?? "")).filter(Boolean);
  return { title, tabs };
}

export async function addTab(id: string, title: string): Promise<void> {
  await googleCall("POST", `${API}/${enc(id)}:batchUpdate`, { requests: [{ addSheet: { properties: { title } } }] });
}

/** Every row of a tab, as text the way the sheet shows it. */
export async function readTab(id: string, tab: string): Promise<string[][]> {
  const d = await googleCall("GET", `${API}/${enc(id)}/values/${enc(a1(tab, "A1:AZ"))}?majorDimension=ROWS&valueRenderOption=FORMATTED_VALUE`);
  return ((d.values as unknown[][] | undefined) ?? []).map(r => (r ?? []).map(c => (c === null || c === undefined ? "" : String(c))));
}

export async function appendRows(id: string, tab: string, rows: string[][]): Promise<void> {
  await googleCall("POST", `${API}/${enc(id)}/values/${enc(a1(tab, "A1"))}:append?valueInputOption=RAW&insertDataOption=INSERT_ROWS`, { values: rows });
}

export async function writeCells(id: string, data: { range: string; values: string[][] }[]): Promise<void> {
  if (!data.length) return;
  await googleCall("POST", `${API}/${enc(id)}/values:batchUpdate`, { valueInputOption: "RAW", data });
}

/** "3 Nov 2026, 4:30 pm" in the business's time zone. */
export function sheetTime(at: Date, tz = BUSINESS_TZ()): string {
  const date = new Intl.DateTimeFormat("en-IN", { timeZone: tz, day: "numeric", month: "short", year: "numeric" }).format(at);
  const time = new Intl.DateTimeFormat("en-IN", { timeZone: tz, hour: "numeric", minute: "2-digit", hour12: true }).format(at);
  return `${date}, ${time}`;
}

const EVENT_WORDS: Record<OutboundEvent["key"], string> = {
  "lead.created": "New lead",
  "chat.escalated": "Needs a person",
  "contact.opted_out": "Opted out",
  "lead.stage_changed": "Stage changed",
};

/** The row an event becomes, in LEAD_HEADERS order. */
export function leadRow(e: OutboundEvent, at = new Date()): string[] {
  const said = (e.key === "contact.opted_out" ? e.reason ?? e.text ?? "" : e.text ?? e.reason ?? "").replace(/\s+/g, " ").trim();
  return [
    sheetTime(at),
    EVENT_WORDS[e.key] ?? e.key,
    e.name.trim(),
    e.phone ? `+${e.phone}` : "",
    e.leadForm ? "Facebook / Instagram lead form" : channelLabel(e.platform),
    e.email ?? "",
    said.slice(0, 1000),
  ];
}

// ── The tab a business messages from ─────────────────────────────────────────

const PHONE_HEADER = /phone|mobile|whats\s*app|contact\s*(no|number)|^number$|^cell/i;
const NAME_HEADER = /^(full\s*)?name$|customer\s*name|student\s*name|lead\s*name|^first\s*name$/i;
const EMAIL_HEADER = /e-?mail/i;

export interface SheetColumns { phone: number; name: number; email: number; status: number; headers: string[] }

/** Which column is which, from the header row. -1 when absent. */
export function columnsOf(header: string[]): SheetColumns {
  const h = header.map(c => (c ?? "").trim());
  const find = (re: RegExp) => h.findIndex(c => c && re.test(c) && c.toLowerCase() !== STATUS_HEADER.toLowerCase());
  return {
    phone: find(PHONE_HEADER),
    name: find(NAME_HEADER),
    email: find(EMAIL_HEADER),
    status: h.findIndex(c => c.toLowerCase() === STATUS_HEADER.toLowerCase()),
    headers: h,
  };
}

/** The template-variable names for a header row: "Fee Amount" → fee_amount. Unnamed columns are skipped. */
export function columnKeys(header: string[]): string[] {
  const seen = new Set<string>();
  return header.map((c, i) => {
    if (!c.trim() || c.trim().toLowerCase() === STATUS_HEADER.toLowerCase()) return "";
    let k = slug(c);
    if (k === "received") k = `column_${colLetter(i).toLowerCase()}`;
    while (seen.has(k)) k = `${k}_${colLetter(i).toLowerCase()}`;
    seen.add(k);
    return k;
  });
}

const rowHasContent = (r: string[], skip: number) => r.some((c, i) => i !== skip && c.trim() !== "");

/**
 * Get a tab ready to be watched: a status column in its header row and, the
 * first time this tab is connected, every row already there marked so it is
 * never messaged — connecting a sheet of 2,000 old leads must not message
 * 2,000 people. Clearing a row's status cell later messages it.
 */
export async function prepareSendTab(id: string, tab: string, baselineDone: boolean): Promise<{ columns: string[]; marked: number }> {
  const rows = await readTab(id, tab);
  const header = rows[0] ?? [];
  const cols = columnsOf(header);
  if (cols.phone < 0) {
    throw new DeliveryError(`The first row of “${tab}” needs a column called Phone (or Mobile, or WhatsApp): that's who gets the message.`);
  }
  const statusCol = cols.status >= 0 ? cols.status : header.length;
  const writes: { range: string; values: string[][] }[] = [];
  if (cols.status < 0) writes.push({ range: a1(tab, `${colLetter(statusCol)}1`), values: [[STATUS_HEADER]] });
  let marked = 0;
  if (!baselineDone) {
    for (let i = 1; i < rows.length; i++) {
      const r = rows[i];
      if (!rowHasContent(r, statusCol) || (r[statusCol] ?? "").trim()) continue;
      writes.push({ range: a1(tab, `${colLetter(statusCol)}${i + 1}`), values: [["Already here when Mindbird was connected: not messaged. Clear this cell to message it."]] });
      marked++;
    }
  }
  await writeCells(id, writes);
  return { columns: columnKeys(header).filter(Boolean), marked };
}

// ── The connection ───────────────────────────────────────────────────────────

const chosenEvents = (config: Record<string, string>) =>
  (config.events ?? "").split(",").map(s => s.trim()).filter(k => k && k !== "none");

export const googleSheetsProvider: OutboundProvider = {
  async connect({ config }) {
    if (!googleRobotEmail()) return { ok: false, detail: NOT_SET_UP };
    const id = spreadsheetIdFrom(config.spreadsheetUrl ?? "");
    if (!id) return { ok: false, detail: "Paste the sheet's link: open the sheet and copy the address from your browser (it contains /spreadsheets/d/…)." };
    const events = chosenEvents(config);
    const sendTab = (config.sendTab ?? "").trim();
    if (!events.length && !sendTab) return { ok: false, detail: "Choose what this sheet is for: tick at least one event to log, or name a tab to message rows from." };

    try {
      const meta = await sheetMeta(id);
      const parts = [`Connected to “${meta.title || "your sheet"}”.`];
      const out: Record<string, string> = { spreadsheetId: id, sheetTitle: meta.title };

      if (events.length) {
        const leadsTab = (config.leadsTab ?? "").trim() || DEFAULT_LEADS_TAB;
        if (!meta.tabs.includes(leadsTab)) await addTab(id, leadsTab);
        const top = (await readTab(id, leadsTab))[0] ?? [];
        if (!top.some(c => c.trim())) await writeCells(id, [{ range: a1(leadsTab, "A1"), values: [LEAD_HEADERS] }]);
        parts.push(`Events go to the “${leadsTab}” tab.`);
      }

      if (sendTab) {
        if (!meta.tabs.includes(sendTab)) {
          return { ok: false, detail: `This sheet has no tab called “${sendTab}”. Its tabs are: ${meta.tabs.map(t => `“${t}”`).join(", ")}.` };
        }
        const key = `${id}|${sendTab}`;
        const { columns, marked } = await prepareSendTab(id, sendTab, config.baselineFor === key);
        out.sendColumns = columns.join(",");
        out.baselineFor = key;
        parts.push(`New rows in “${sendTab}” are picked up within a couple of minutes; set what they're sent under Messages.`);
        if (marked) parts.push(`The ${marked} row${marked === 1 ? "" : "s"} already there ${marked === 1 ? "was" : "were"} marked and won't be messaged.`);
      } else {
        // Watching switched off: the next time it is switched on, the rows
        // added meanwhile are treated as old, not as a backlog to message.
        out.baselineFor = "";
        out.sendColumns = "";
      }
      return { ok: true, detail: parts.join(" "), config: out };
    } catch (err) {
      return { ok: false, detail: accessProblem(err) };
    }
  },

  async send({ event, config }) {
    const id = config.spreadsheetId || spreadsheetIdFrom(config.spreadsheetUrl ?? "");
    if (!id) throw new DeliveryError("No sheet is saved. Open the settings and paste the sheet's link again.");
    const tab = (config.leadsTab ?? "").trim() || DEFAULT_LEADS_TAB;
    const row = leadRow(event);
    try {
      await appendRows(id, tab, [row]);
    } catch (err) {
      // The tab was renamed or deleted: put it back once, then try again.
      if (err instanceof GoogleApiError && err.status === 400 && /parse range/i.test(err.message)) {
        await addTab(id, tab);
        await appendRows(id, tab, [LEAD_HEADERS, row]);
        return { sent: true, detail: `The “${tab}” tab was missing, so Mindbird added it again with this row.` };
      }
      if (err instanceof GoogleApiError && (err.status === 403 || err.status === 404)) throw new DeliveryError(accessProblem(err));
      throw err;
    }
    return { sent: true, detail: `Added a row to “${tab}”.` };
  },
};

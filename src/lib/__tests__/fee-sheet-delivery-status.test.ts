// The fee sheet's "Delivery Status" and "What it means" columns.
//
// The sheet could only write "Sent to Mindbird", so a run WhatsApp refused
// (13 Dec 2026, "Authentication Error") looked sent. It now reads each
// broadcast's per-person status from GET /api/broadcast/status and writes the
// same words the portal uses. The script runs here against a fake sheet and a
// fake Mindbird, with Apps Script's globals stubbed.
import { describe, it, expect, beforeEach } from "vitest";
import { readFileSync } from "node:fs";

const SRC = readFileSync(`${process.cwd()}/scripts/google-sheets/fee-reminders.gs`, "utf8");
const ID1 = "11111111-1111-4111-8111-111111111111";
const ID_OLD = "22222222-2222-4222-8222-222222222222";
const ID_GONE = "33333333-3333-4333-8333-333333333333";
const HEAD = ["Student Name", "Mobile Number", "Email Address", "Installment Due Date", "Installment Amount", "Installment ID", "WA Status", "WA Sent At", "WA Sent For"];

type Resp = { code: number; body: unknown };
let grid: string[][];
let props: Record<string, string>;
let calls: { url: string; headers: Record<string, string>; method: string }[];
let respond: (url: string) => Resp;

function load() {
  const width = () => Math.max(...grid.map(r => r.length));
  const sheet = {
    getDataRange: () => ({ getDisplayValues: () => grid.map(r => Array.from({ length: width() }, (_, i) => r[i] ?? "")) }),
    getLastColumn: () => width(),
    getRange: (r: number, c: number) => ({
      setValue: (v: unknown) => { grid[r - 1] ??= []; grid[r - 1][c - 1] = String(v); },
      setValues: (vs: unknown[][]) => vs.forEach((row, i) => row.forEach((v, j) => { grid[r - 1 + i] ??= []; grid[r - 1 + i][c - 1 + j] = String(v); })),
    }),
  };
  const globals = {
    SpreadsheetApp: { getActive: () => ({ getSheets: () => [sheet], getSheetByName: () => sheet }), getUi: () => ({ alert: () => {} }) },
    PropertiesService: {
      getScriptProperties: () => ({ getProperty: (k: string) => props[k] ?? null, setProperty: (k: string, v: string) => { props[k] = v; } }),
      getUserProperties: () => ({ getProperty: (k: string) => (k === "MINDBIRD_API_KEY" ? "mb_live_test" : null) }),
    },
    LockService: { getScriptLock: () => ({ tryLock: () => true, releaseLock: () => {} }) },
    UrlFetchApp: {
      fetch: (url: string, o: { method?: string; headers?: Record<string, string> }) => {
        calls.push({ url, headers: o.headers ?? {}, method: o.method ?? "get" });
        const r = respond(url);
        return { getResponseCode: () => r.code, getContentText: () => JSON.stringify(r.body) };
      },
    },
    // Before the 12:30 send time, so the 5-minute job never sends here.
    Utilities: { formatDate: (_d: Date, _tz: string, fmt: string) => (fmt === "HH:mm" ? "09:00" : "2026-12-14") },
    ScriptApp: {},
  };
  const names = Object.keys(globals);
  return new Function(...names, `${SRC}\n;return { refreshDeliveryStatus, sendFeeReminders, mark_, columnsOf_, sheet_ };`)(...Object.values(globals)) as {
    refreshDeliveryStatus: () => void; sendFeeReminders: () => void;
    mark_: (sheet: unknown, col: Record<string, number>, row: number, status: string, at: string, fp: string) => void;
    columnsOf_: (sheet: unknown, header: string[]) => Record<string, number>; sheet_: () => unknown;
  };
}

const person = (phone: string, status: string, meaning: string) => ({ phone, name: "x", status, meaning, sentAt: null, deliveredAt: null, readAt: null });
const col = (name: string) => grid[0].indexOf(name);
const cell = (row: number, name: string) => grid[row][col(name)] ?? "";

beforeEach(() => {
  props = { MINDBIRD_URL: "https://app.example.test/" };
  calls = [];
  grid = [
    HEAD,
    ["Asha Rao", "9876500001", "", "20 Dec 2026", "19080", "I-1", `Sent to Mindbird · Queued · broadcast ${ID1}`, "14 Dec 2026", "fp"],
    ["Ben Cole", "+1 415 555 0123", "", "20 Dec 2026", "5000", "I-2", `🇺🇸 United States / Canada · Sent to Mindbird · Queued · broadcast ${ID1}`, "14 Dec 2026", "fp"],
    ["Chitra", "9876500003", "", "20 Dec 2026", "abc", "I-3", `Not sent: "abc" is not an amount`, "", ""],
    ["Dev", "9876500004", "", "20 Dec 2026", "100", "I-4", "", "", ""],
    ["Esha", "9876500005", "", "1 Oct 2026", "100", "I-5", `Sent to Mindbird · Queued · broadcast ${ID_OLD}`, "1 Oct 2026", "fp"],
    ["Farid", "9876500006", "", "1 Oct 2026", "100", "I-6", `Sent to Mindbird · Queued · broadcast ${ID_GONE}`, "1 Oct 2026", "fp"],
  ];
  respond = (url) => {
    if (url.includes("series=fee-reminders")) return { code: 200, body: { success: true, campaigns: [
      { campaignId: ID1, recipients: [person("919876500001", "Read", "The person opened the message."), person("14155550123", "Failed", "We couldn't connect to this WhatsApp number when sending, so nothing went out.")] },
    ] } };
    if (url.includes("campaignId=")) return { code: 200, body: { success: true, campaigns: [
      { campaignId: ID_OLD, recipients: [person("919876500005", "Delivered", "It reached the phone.")] },
    ] } };
    return { code: 404, body: {} };
  };
});

describe("refreshDeliveryStatus", () => {
  it("adds the two columns and fills each row with the word and what it means", () => {
    load().refreshDeliveryStatus();
    expect(grid[0]).toContain("Delivery Status");
    expect(grid[0]).toContain("What it means");
    expect(cell(1, "Delivery Status")).toBe("Read");
    expect(cell(1, "What it means")).toBe("The person opened the message.");
    expect(cell(2, "Delivery Status")).toBe("Failed");                 // matched on the number, flag or not
    expect(cell(2, "What it means")).toMatch(/couldn't connect/);
    expect(cell(3, "Delivery Status")).toBe("Skipped");                // the sheet refused it itself
    expect(cell(3, "What it means")).toBe(`"abc" is not an amount`);
    expect(cell(4, "Delivery Status")).toBe("");                      // never sent: left alone
    expect(cell(5, "Delivery Status")).toBe("Delivered");             // older run, asked for by id
    expect(cell(6, "Delivery Status")).toBe("Unknown");               // Mindbird has no such broadcast
  });

  it("asks once for the last 30 days of the series, then by id only for rows never filled", () => {
    load().refreshDeliveryStatus();
    expect(calls).toHaveLength(2);
    expect(calls[0].url).toBe("https://app.example.test/api/broadcast/status?series=fee-reminders&days=30");
    expect(calls[0].method).toBe("get");
    expect(calls[0].headers.Authorization).toBe("Bearer mb_live_test");
    expect(calls[1].url).toContain(`campaignId=${ID_OLD}`);
    expect(calls[1].url).toContain(`campaignId=${ID_GONE}`);
    expect(calls[1].url).not.toContain(ID1);
    // A second pass: the old rows are filled now, so only the series is asked for.
    calls = [];
    load().refreshDeliveryStatus();
    expect(calls).toHaveLength(1);
  });

  it("a refusal writes nothing and says why", () => {
    respond = () => ({ code: 401, body: { error: "Unauthorized" } });
    expect(() => load().refreshDeliveryStatus()).toThrow(/Unauthorized/);
    expect(cell(1, "Delivery Status")).toBe("");
  });
});

describe("the 5-minute job", () => {
  it("refreshes at most every 30 minutes", () => {
    props.LAST_REFRESH = String(Date.now() - 10 * 60_000);
    load().sendFeeReminders();
    expect(calls).toHaveLength(0);
    props.LAST_REFRESH = String(Date.now() - 31 * 60_000);
    load().sendFeeReminders();
    expect(calls.length).toBeGreaterThan(0);
    expect(Number(props.LAST_REFRESH)).toBeGreaterThan(Date.now() - 60_000);
  });
});

describe("a new send resets the row's delivery status", () => {
  it("sent: Waiting until the next refresh; refused: Skipped with the reason", () => {
    const s = load();
    load().refreshDeliveryStatus();                       // row 1 now says Read
    const sheet = s.sheet_();
    const c = s.columnsOf_(sheet, grid[0]);
    s.mark_(sheet, c, 2, `Sent to Mindbird · Queued · broadcast ${ID1}`, "15 Dec 2026", "fp2");
    expect(cell(1, "Delivery Status")).toBe("Waiting");
    s.mark_(sheet, c, 2, "Not sent: template not approved", "", "");
    expect(cell(1, "Delivery Status")).toBe("Skipped");
    expect(cell(1, "What it means")).toBe("Template not approved");
  });
});

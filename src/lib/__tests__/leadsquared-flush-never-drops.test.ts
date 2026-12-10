import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

// Regression cover for a real, day-long silent outage (24 Aug 2026).
//
// The "Whatsapp chat logs" custom activity was deactivated inside LeadSquared,
// so every ProspectActivity.svc/Create was rejected. Two code defects turned a
// CRM config change into DATA LOSS:
//
//   1. LeadSquared reports invalid input as HTTP 500 (MXException) and even as
//      HTTP 200 with {"Status":"Failed"} — the 200 case was read as SUCCESS and
//      the buffered messages were deleted immediately.
//   2. On failure the buffer row was deleted once it hit an attempt cap, so
//      real customer messages that existed nowhere else in the CRM were thrown
//      away — while lsqHealthCheck (a READ probe) still reported "Connected".
//
// A buffered session is the only record that these messages still owe the CRM,
// so the contract is now: NEVER delete a buffered row on failure. Hold it, and
// let it flush itself once the CRM side is fixed.
type Row = Record<string, unknown>;

function makeFakeDb() {
  const rows: Row[] = [];
  let seq = 0;
  const applyFilters = (list: Row[], f: [string, unknown][]) => list.filter(r => f.every(([k, v]) => r[k] === v));

  function from(table: string) {
    return {
      select(_cols?: string, _opts?: unknown) {
        const filters: [string, unknown][] = [];
        let sortKey: string | null = null, cap: number | null = null;
        const b = {
          match(o: Row) { filters.push(...(Object.entries(o) as [string, unknown][])); return b; },
          eq(k: string, v: unknown) { filters.push([k, v]); return b; },
          gt(k: string, v: number) {
            const list = applyFilters(rows, filters).filter(r => Number(r[k]) > v);
            filters.length = 0; (b as unknown as { _pre: Row[] })._pre = list; return b;
          },
          lte(k: string, v: string) {
            const list = applyFilters(rows, filters).filter(r => (r[k] as string) <= v);
            filters.length = 0; (b as unknown as { _pre: Row[] })._pre = list; return b;
          },
          order(k: string) { sortKey = k; return b; },
          limit(n: number) { cap = n; return b; },
          async maybeSingle() {
            const l = applyFilters(rows, filters);
            return { data: l[0] ? { ...l[0] } : null, error: null };
          },
          then(res: (v: { data: Row[]; error: null; count: number }) => void) {
            const pre = (b as unknown as { _pre?: Row[] })._pre;
            let l = pre ?? applyFilters(rows, filters);
            if (sortKey) l = [...l].sort((x, y) => String(x[sortKey!]).localeCompare(String(y[sortKey!])));
            if (cap != null) l = l.slice(0, cap);
            res({ data: l.map(r => ({ ...r })), error: null, count: l.length });
          },
        };
        return b;
      },
      insert(o: Row) {
        if (rows.some(r => r.kind === o.kind && r.phone === o.phone && r.channel === o.channel))
          return Promise.resolve({ data: null, error: { message: "duplicate key" } });
        rows.push({ id: `row_${seq++}`, attempts: 0, status: "pending", last_message_at: new Date().toISOString(), ...o });
        return Promise.resolve({ data: [o], error: null });
      },
      upsert(_o: Row, _opts?: unknown) { return Promise.resolve({ data: null, error: null }); },
      update(patch: Row) {
        const filters: [string, unknown][] = [];
        const b = {
          eq(k: string, v: unknown) { filters.push([k, v]); return b; },
          select(_c?: string) {
            const l = applyFilters(rows, filters);
            for (const r of l) Object.assign(r, patch);
            return Promise.resolve({ data: l.map(r => ({ id: r.id })), error: null });
          },
          then(res: (v: { data: Row[]; error: null }) => void) {
            const l = applyFilters(rows, filters);
            for (const r of l) Object.assign(r, patch);
            res({ data: l.map(r => ({ ...r })), error: null });
          },
        };
        return b;
      },
      delete() {
        const filters: [string, unknown][] = [];
        const b = {
          eq(k: string, v: unknown) { filters.push([k, v]); return b; },
          then(res: (v: { error: null }) => void) {
            if (table === "wa_crm_session") deletedSessionRows.push(...applyFilters(rows, filters).map(r => ({ ...r })));
            for (const r of applyFilters(rows, filters)) { const i = rows.indexOf(r); if (i >= 0) rows.splice(i, 1); }
            res({ error: null });
          },
        };
        return b;
      },
    };
  }
  return { from, __rows: rows };
}

const deletedSessionRows: Row[] = [];
const fakeDb = makeFakeDb();
vi.mock("../supabase", () => ({ db: () => fakeDb }));

const { pushWaActivity, flushCrmSessions } = await import("../leadsquared");

/** Lead lookup always succeeds; the activity Create responds however the test says. */
function stubCreate(resp: { ok: boolean; status?: number; text: string }) {
  vi.stubGlobal("fetch", vi.fn(async (url: unknown) => {
    if (String(url).includes("RetrieveLeadByPhoneNumber"))
      return { ok: true, json: async () => [{ ProspectID: "LEAD1" }] } as unknown as Response;
    return { ok: resp.ok, status: resp.status ?? (resp.ok ? 200 : 500), text: async () => resp.text } as unknown as Response;
  }));
}

async function bufferOneDueSession(phone: string) {
  await pushWaActivity({ phone, direction: "outbound", body: "Fees are 80,240", via: "agent" });
  fakeDb.__rows[0].last_message_at = new Date(Date.now() - 11 * 60_000).toISOString();
}

describe("flushCrmSessions never discards buffered customer messages", () => {
  beforeEach(() => {
    fakeDb.__rows.length = 0;
    deletedSessionRows.length = 0;
    process.env.LSQ_ACCESS_KEY = "ak";
    process.env.LSQ_SECRET_KEY = "sk";
    process.env.LSQ_API_HOST = "https://api-test.leadsquared.com";
    process.env.LSQ_ACTIVITY_CODE = "210";
    process.env.LSQ_SESSION_GAP_MINUTES = "10";
    delete process.env.LSQ_AUTOCREATE_LEADS;
  });
  afterEach(() => vi.unstubAllGlobals());

  it("does NOT count LeadSquared's HTTP 200 + {\"Status\":\"Failed\"} as a successful push", async () => {
    // The exact shape LSQ returns for a deactivated activity type. Trusting
    // res.ok here deleted the buffer row and lost the messages outright.
    stubCreate({ ok: true, status: 200, text: '{"Status":"Failed","Message":{"Message":"Invalid event code"}}' });
    await bufferOneDueSession("+919000000101");

    const r = await flushCrmSessions();
    expect(r.flushed).toBe(0);
    expect(fakeDb.__rows.length).toBe(1);
    expect(deletedSessionRows).toHaveLength(0);
  });

  it("treats an MXException 500 as permanent and holds the row at the slowest backoff", async () => {
    stubCreate({ ok: false, status: 500, text: '{"Status":"Error","ExceptionType":"MXInvalidActivityException","ExceptionMessage":"Event Code is invalid or empty","IsMXException":true}' });
    await bufferOneDueSession("+919000000102");

    const r = await flushCrmSessions();
    expect(r.deferred).toBe(1);
    expect(fakeDb.__rows.length).toBe(1);
    // Slowest tier (24h) on the FIRST attempt — a config error can't self-heal
    // in five minutes, so we must not hammer LSQ until a human fixes it.
    const waitMs = new Date(fakeDb.__rows[0].last_message_at as string).getTime() - Date.now();
    expect(waitMs).toBeGreaterThan(23 * 60 * 60_000);
  });

  it("still ramps gently for a genuine transient outage", async () => {
    stubCreate({ ok: false, status: 503, text: "Service Unavailable" });
    await bufferOneDueSession("+919000000103");

    await flushCrmSessions();
    expect(fakeDb.__rows[0].attempts).toBe(1);
    const waitMs = new Date(fakeDb.__rows[0].last_message_at as string).getTime() - Date.now();
    expect(waitMs).toBeLessThan(10 * 60_000);      // first tier is minutes, not a day
    expect(waitMs).toBeGreaterThan(0);
  });

  it("keeps the messages through many consecutive failures instead of dropping them at a cap", async () => {
    stubCreate({ ok: false, status: 500, text: '{"IsMXException":true,"ExceptionMessage":"Invalid event code"}' });
    await bufferOneDueSession("+919000000104");

    for (let i = 0; i < 8; i++) {
      fakeDb.__rows[0].last_message_at = new Date(Date.now() - 11 * 60_000).toISOString();
      await flushCrmSessions();
    }
    expect(fakeDb.__rows.length).toBe(1);            // survived well past the old cap of 5
    expect(deletedSessionRows).toHaveLength(0);
    expect(fakeDb.__rows[0].lines).toEqual(["➡️ Agent: Fees are 80,240"]);
  });

  it("flushes and clears the row as soon as LeadSquared accepts it again", async () => {
    stubCreate({ ok: false, status: 500, text: '{"IsMXException":true,"ExceptionMessage":"Invalid event code"}' });
    await bufferOneDueSession("+919000000105");
    await flushCrmSessions();
    expect(fakeDb.__rows.length).toBe(1);

    // Operator reactivates the custom activity in LeadSquared — no redeploy,
    // no backfill: the held row posts itself on the next due flush.
    stubCreate({ ok: true, status: 200, text: '{"Status":"Success"}' });
    fakeDb.__rows[0].last_message_at = new Date(Date.now() - 11 * 60_000).toISOString();
    const r = await flushCrmSessions();
    expect(r.flushed).toBe(1);
    expect(fakeDb.__rows.length).toBe(0);
  });
});

// 9 Dec 2026, 00:25 IST: LeadSquared rate-limited a burst of 56 chat notes.
// Its 429 body carries "Status":"Error", which read as "LeadSquared rejected the
// request itself", so every one was parked for 24 hours (the red bar all the
// next morning) and each also cost a lead lookup while still throttled.
const RATE_LIMITED = '{"Status":"Error","ExceptionType":"MXAPIRateLimitExceededException","ExceptionMessage":"API calls exceeded the limit of 25 in 5 second(s)"}';

describe("a LeadSquared rate limit is a wait, not a rejection", () => {
  beforeEach(() => {
    fakeDb.__rows.length = 0;
    deletedSessionRows.length = 0;
    process.env.LSQ_ACCESS_KEY = "ak";
    process.env.LSQ_SECRET_KEY = "sk";
    process.env.LSQ_API_HOST = "https://api-test.leadsquared.com";
    process.env.LSQ_ACTIVITY_CODE = "210";
    process.env.LSQ_SESSION_GAP_MINUTES = "10";
  });
  afterEach(() => vi.unstubAllGlobals());

  it("holds a rate-limited chat for minutes, not a day, with no extra lead lookup", async () => {
    stubCreate({ ok: false, status: 429, text: RATE_LIMITED });
    await bufferOneDueSession("+919000000201");
    const calls = (fetch as unknown as { mock: { calls: unknown[][] } }).mock.calls;
    const before = calls.length;

    const r = await flushCrmSessions();
    expect(r.deferred).toBe(1);
    const waitMs = new Date(fakeDb.__rows[0].last_message_at as string).getTime() - Date.now();
    expect(waitMs).toBeLessThan(10 * 60_000);
    expect(waitMs).toBeGreaterThan(0);
    expect(calls.slice(before).filter(c => String(c[0]).includes("RetrieveLeadByPhoneNumber"))).toHaveLength(0);
  });

  it("stops for this run at the first rate limit, leaving the rest due", async () => {
    stubCreate({ ok: false, status: 429, text: RATE_LIMITED });
    await pushWaActivity({ phone: "+919000000202", direction: "outbound", body: "one", via: "agent" });
    await pushWaActivity({ phone: "+919000000203", direction: "outbound", body: "two", via: "agent" });
    for (const row of fakeDb.__rows) row.last_message_at = new Date(Date.now() - 11 * 60_000).toISOString();
    const calls = (fetch as unknown as { mock: { calls: unknown[][] } }).mock.calls;
    const before = calls.length;

    await flushCrmSessions();
    expect(calls.slice(before).filter(c => String(c[0]).includes("ProspectActivity.svc/Create"))).toHaveLength(1);
    expect(fakeDb.__rows.map(r => r.attempts).sort()).toEqual([0, 1]);
  });

  it("a real rejection is still permanent", async () => {
    stubCreate({ ok: false, status: 500, text: '{"Status":"Error","ExceptionType":"MXInvalidActivityException","ExceptionMessage":"Event Code is invalid or empty","IsMXException":true}' });
    await bufferOneDueSession("+919000000204");
    await flushCrmSessions();
    const waitMs = new Date(fakeDb.__rows[0].last_message_at as string).getTime() - Date.now();
    expect(waitMs).toBeGreaterThan(23 * 60 * 60_000);
  });
});

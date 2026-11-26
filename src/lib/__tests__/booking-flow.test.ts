// "Book a slot": a customer books a time on the business's Google Calendar
// from a chat — driven here through the real flow engine, with the database
// in memory and Google scripted.
//
// What these pin: the customer only ever picks from times this session was
// shown (a typed time that was not offered books nothing); a time someone
// else took meanwhile is never double-booked; a chat with nothing to offer
// reaches a person instead of silence; and the calendar is always the one of
// the business the chat belongs to.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { generateKeyPairSync } from "node:crypto";

const CAL = "team@example.com";
const h = vi.hoisted(() => ({
  tables: { wa_flows: [] as Record<string, unknown>[], wa_flow_sessions: [] as Record<string, unknown>[] },
  caller: "t1" as string | null,
  isolation: false,
  calendar: null as null | { row: Record<string, unknown>; secrets: Record<string, string> },
  calendarAskedFor: [] as string[],
  escalated: [] as string[],
  attributes: [] as Record<string, string>[],
}));

// A tiny PostgREST stand-in: eq filters, maybeSingle, upsert on a key, delete.
vi.mock("../supabase", () => {
  const db = () => ({
    from(table: "wa_flows" | "wa_flow_sessions") {
      const rows = h.tables[table];
      const filters: [string, unknown][] = [];
      let mode: "select" | "delete" = "select";
      const match = () => rows.filter(r => filters.every(([k, v]) => r[k] === v));
      const q = {
        select: () => q,
        order: () => q,
        eq: (k: string, v: unknown) => { filters.push([k, v]); return q; },
        delete: () => { mode = "delete"; return q; },
        maybeSingle: async () => ({ data: match()[0] ?? null, error: null }),
        upsert: async (row: Record<string, unknown>) => {
          const i = rows.findIndex(r => r.conversation_id === row.conversation_id);
          if (i >= 0) rows[i] = row; else rows.push(row);
          return { error: null };
        },
        then: (res: (v: { data: unknown; error: null }) => unknown) => {
          if (mode === "delete") { for (const r of match()) rows.splice(rows.indexOf(r), 1); return Promise.resolve(res({ data: null, error: null })); }
          return Promise.resolve(res({ data: match(), error: null }));
        },
      };
      return q;
    },
  });
  return { db, serviceDb: db };
});
vi.mock("../tenantstore", () => ({ callerTenantId: () => h.caller, currentTenantId: () => h.caller }));
vi.mock("../ai-tenant", () => ({ isolationOn: () => h.isolation, aiTenantId: () => h.caller }));
vi.mock("../integrations/store", () => ({
  getIntegrationWithSecrets: async (tenantId: string, kind: string) => {
    h.calendarAskedFor.push(tenantId);
    return kind === "google_calendar" && h.calendar && h.calendar.row.tenantId === tenantId ? h.calendar : null;
  },
}));
vi.mock("../messaging-settings", () => ({
  isAiEnabled: async () => false, getFlowNudge: async () => null, getFlowReminders: async () => null,
}));
vi.mock("../store", async (orig) => ({
  ...(await orig<typeof import("../store")>()),
  getContactByPhone: async () => null,
  setContactAttributes: async (_p: string, a: Record<string, string>) => { h.attributes.push(a); },
  setConversationStatus: async (id: string, s: string) => { if (s === "escalated") h.escalated.push(id); },
  claimReply: async () => undefined,
  setConversationKbTag: async () => undefined,
}));

const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048, privateKeyEncoding: { type: "pkcs8", format: "pem" }, publicKeyEncoding: { type: "spki", format: "pem" } });
const ROBOT = "mindbird-bot@mindbird-prod.iam.gserviceaccount.com";

const { handleFlowMessage, drySender } = await import("../flowengine");
const booking = await import("../booking");
const { resetGoogleToken } = await import("../integrations/google/auth");
const { silentDrops } = await import("../flowaudit");
type Out = { kind: string; body: string; options?: string[] };

// ── Google, scripted ─────────────────────────────────────────────────────────
let busy: { start: string; end: string }[] = [];
let inserted: Record<string, unknown>[] = [];
let calls: string[] = [];
function serveGoogle() {
  vi.stubGlobal("fetch", async (url: string, init: RequestInit = {}) => {
    calls.push(`${init.method ?? "GET"} ${decodeURIComponent(url)}`);
    if (/oauth2\.googleapis\.com\/token/.test(url)) return Response.json({ access_token: "tok", expires_in: 3600 });
    if (/\/freeBusy$/.test(url)) return Response.json({ calendars: { [CAL]: { busy } } });
    if (/\/events\?sendUpdates=none$/.test(url) && init.method === "POST") {
      inserted.push(JSON.parse(String(init.body)));
      return Response.json({ id: `ev${inserted.length}`, htmlLink: "https://calendar.google.com/event?eid=x" });
    }
    throw new TypeError(`unexpected ${url}`);
  });
}

// Tue 3 Nov 2026, 09:00 in India. Only Date is faked: request timeouts still run.
const NOW = new Date("2026-11-03T03:30:00Z");

const FLOW = {
  // A flow belongs to a business (flowengine.ts flowOwner) — t1, the chat's.
  id: "f1", tenant_id: "t1", name: "Book a call", active: true, trigger_keywords: ["book"], platform: "whatsapp", channel_ids: [],
  graph: {
    nodes: [
      { id: "start", type: "start", position: { x: 0, y: 0 }, data: {} },
      { id: "b1", type: "book", position: { x: 0, y: 0 }, data: { text: "When suits you?" } },
      { id: "m1", type: "message", position: { x: 0, y: 0 }, data: { text: "We'll send a reminder before {{booking_time}}." } },
    ],
    edges: [{ id: "e1", source: "start", target: "b1" }, { id: "e2", source: "b1", target: "m1", sourceHandle: "booked" }],
  },
};

const calendarFor = (tenantId: string) => ({ row: { id: "c1", tenantId, kind: "google_calendar", status: "connected", config: { calendarId: CAL } }, secrets: { token: "x" } });

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  h.tables.wa_flows = [structuredClone(FLOW)];
  h.tables.wa_flow_sessions = [];
  h.caller = "t1"; h.isolation = false; h.calendar = calendarFor("t1");
  h.calendarAskedFor = []; h.escalated = []; h.attributes = [];
  busy = []; inserted = []; calls = [];
  process.env.GOOGLE_SERVICE_ACCOUNT_JSON = JSON.stringify({ client_email: ROBOT, private_key: privateKey });
  resetGoogleToken();
  serveGoogle();
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); delete process.env.GOOGLE_SERVICE_ACCOUNT_JSON; });

async function say(text: string, out: Out[] = []) {
  const handled = await handleFlowMessage("conv-1", "919876500001", text, { sender: drySender(out), onlyFlowId: "f1", allowInactive: true });
  return { handled, out };
}

describe("booking from a chat (simulator)", () => {
  it("offers free days, then that day's times, then confirms — and books nothing in a test", async () => {
    const a = await say("book");
    expect(a.out[0]).toMatchObject({ kind: "list", body: "When suits you?" });
    expect(a.out[0].options?.[0]).toBe("Tue 3 Nov");
    expect(a.out[0].options).not.toContain("Sun 8 Nov");   // a day off

    const b = await say("Wed 4 Nov");
    expect(b.out[0].kind).toBe("list");
    expect(b.out[0].body).toBe("Pick a time (Wed 4 Nov):");
    expect(b.out[0].options?.slice(0, 2)).toEqual(["10:00 am", "10:30 am"]);
    expect(b.out[0].options?.slice(-2)).toEqual([booking.LATER, booking.ANOTHER_DAY]);

    const c = await say("10:30 am");
    expect(c.out.map(o => o.body)).toEqual([
      "(Test: nothing was added to the calendar.) You're booked for Wed 4 Nov, 10:30 am. See you then!",
      "We'll send a reminder before Wed 4 Nov, 10:30 am.",
    ]);
    expect(inserted).toHaveLength(0);
    expect(h.tables.wa_flow_sessions).toHaveLength(0);   // the flow finished
  });

  it("pages through a long day and lets them pick another day", async () => {
    await say("book");
    await say("Wed 4 Nov");
    const later = await say(booking.LATER);
    expect(later.out[0].options?.[0]).toBe("2:00 pm");
    const back = await say(booking.ANOTHER_DAY);
    expect(back.out[0].body).toBe("When suits you?");
  });

  it("accepts the number of an option, as typed on Instagram or the website", async () => {
    await say("book");
    const r = await say("2");
    expect(r.out[0].body).toMatch(/^Pick a time \(Wed 4 Nov\)/);
  });

  it("books only a time it offered: a typed time that wasn't on the list books nothing", async () => {
    await say("book");
    await say("Wed 4 Nov");
    const r = await say("3:00 am");
    expect(r.handled).toBe(false);   // off-script: the AI (or the nudge) takes it
    expect(inserted).toHaveLength(0);
    expect(h.tables.wa_flow_sessions).toHaveLength(1);   // still waiting on the times
  });

  it("with no calendar connected, says so and hands the chat to the team", async () => {
    h.calendar = null;
    const r = await say("book");
    expect(r.out.map(o => o.body)).toEqual(["Sorry, there are no free times to book right now. Our team will message you to find a time."]);
    expect(h.tables.wa_flow_sessions).toHaveLength(0);
  });

  it("follows the 'nothing free' path when the flow has one", async () => {
    const f = h.tables.wa_flows[0] as typeof FLOW;
    f.graph.nodes.push({ id: "m2", type: "message", position: { x: 0, y: 0 }, data: { text: "Call us on the number above." } });
    f.graph.edges.push({ id: "e3", source: "b1", target: "m2", sourceHandle: "none" });
    busy = [{ start: "2026-11-01T00:00:00Z", end: "2026-12-01T00:00:00Z" }];   // fully booked
    const r = await say("book");
    expect(r.out.map(o => o.body)).toEqual([
      "Sorry, there are no free times to book right now. Our team will message you to find a time.",
      "Call us on the number above.",
    ]);
  });

  it("reads the calendar of the business the chat belongs to, never another's", async () => {
    h.calendar = calendarFor("t2");   // only ANOTHER business has a calendar
    await say("book");
    expect(h.calendarAskedFor).toEqual(["t1"]);
    expect(calls.filter(c => /freeBusy/.test(c))).toHaveLength(0);
  });

  it("with isolation on and no business in context, reads nobody's calendar", async () => {
    h.caller = null; h.isolation = true;
    // With no business named, the flows read are the company's (workspace.ts).
    h.tables.wa_flows[0].tenant_id = "00000000-0000-0000-0000-000000000001";
    expect(booking.bookingTenant()).toBeNull();
    const r = await say("book");
    expect(h.calendarAskedFor).toEqual([]);
    expect(r.out[0].body).toMatch(/no free times/);
  });

  it("is never reported as a silent dead end by the flow audit: it always says something last", () => {
    const g = { nodes: FLOW.graph.nodes.slice(0, 2), edges: [FLOW.graph.edges[0]] };
    expect(silentDrops(g as never)).toEqual([]);
  });
});

describe("booking for real", () => {
  const d = { text: "When?" };
  const who = { name: "Asha Verma", phone: "919876500001", channel: "WhatsApp", isReal: true };

  async function reachTimes() {
    const out: Out[] = [];
    const start = await booking.startBooking(drySender(out), d);
    if (start.kind !== "waiting") throw new Error("no days");
    const times = await booking.continueBooking(drySender(out), d, start.state, "Wed 4 Nov", who);
    if (times.kind !== "waiting") throw new Error("no times");
    return { state: times.state, out };
  }

  it("re-checks the time, then adds it with the customer's name and number, inviting nobody", async () => {
    const { state } = await reachTimes();
    const r = await booking.continueBooking(drySender([]), d, state, "11:00 am", who);
    expect(r).toMatchObject({ kind: "booked", eventId: "ev1", iso: "2026-11-04T05:30:00.000Z" });
    const ev = inserted[0] as { summary: string; description: string; start: { dateTime: string }; end: { dateTime: string }; attendees?: unknown };
    expect(ev.summary).toBe("Call with Asha Verma");
    expect(ev.description).toContain("WhatsApp: +919876500001");
    expect(ev.start.dateTime).toBe("2026-11-04T05:30:00.000Z");
    expect(ev.end.dateTime).toBe("2026-11-04T06:00:00.000Z");
    expect(ev.attendees).toBeUndefined();
    // freeBusy was asked for exactly that half hour just before the insert.
    const i = calls.findIndex(c => /events\?sendUpdates=none/.test(c));
    expect(calls[i - 1]).toMatch(/POST .*freeBusy$/);
  });

  it("never double-books: a time taken meanwhile is re-offered, not booked", async () => {
    const { state } = await reachTimes();
    busy = [{ start: "2026-11-04T05:30:00Z", end: "2026-11-04T06:00:00Z" }];   // someone took 11:00 IST
    const out: Out[] = [];
    const r = await booking.continueBooking(drySender(out), d, state, "11:00 am", who);
    expect(r.kind).toBe("waiting");
    expect(inserted).toHaveLength(0);
    expect(out[0].body).toBe("That time was just taken. Pick a time (Wed 4 Nov):");
    expect(out[0].options).not.toContain("11:00 am");
  });

  it("a reply is matched only against what was offered", () => {
    const opts = [{ id: "time:2026-11-04T05:30:00.000Z", title: "11:00 am", iso: "2026-11-04T05:30:00.000Z" }];
    expect(booking.pickOption(opts, "11:00 AM")).toBe(opts[0]);
    expect(booking.pickOption(opts, "1")).toBe(opts[0]);
    expect(booking.pickOption(opts, "time:2026-11-04T23:30:00.000Z")).toBeNull();
    expect(booking.pickOption(opts, "2")).toBeNull();
  });
});

describe("list sizes (WhatsApp lists hold ten rows)", () => {
  const day = Array.from({ length: 18 }, (_, i) => new Date(Date.UTC(2026, 10, 4, 4, 30 + i * 30)));
  it("fills a page, then 'Later times' and 'Another day'", () => {
    const p0 = booking.timeOptions(day, 0, true);
    expect(p0).toHaveLength(10);
    expect(p0.slice(-2).map(o => o.title)).toEqual([booking.LATER, booking.ANOTHER_DAY]);
    const p1 = booking.timeOptions(day, 1, true);
    expect(p1.filter(o => o.iso)).toHaveLength(8);
    const p2 = booking.timeOptions(day, 2, true);
    expect(p2.map(o => o.title)).toEqual([...day.slice(16).map(s => o2(s)), booking.ANOTHER_DAY]);
  });
  it("shows all ten when they fit", () => {
    expect(booking.timeOptions(day.slice(0, 10), 0, false).every(o => o.iso)).toBe(true);
  });
  it("offers at most ten days", () => {
    const many = Array.from({ length: 15 }, (_, i) => new Date(Date.UTC(2026, 10, 4 + i, 5)));
    expect(booking.dayOptions(many)).toHaveLength(10);
  });
  const o2 = (s: Date) => booking.timeOptions([s], 0, false)[0].title;
});

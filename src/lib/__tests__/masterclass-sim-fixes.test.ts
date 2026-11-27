// The four faults the masterclass simulation found (27 Nov), each pinned:
//   1. a broadcast could spend the whole daily limit and the session's
//      reminders were then dropped as "too late";
//   2. verifying for next week's session within 3 days of this week's got
//      none of next week's reminders (the frequency cap counted this week's);
//   3. the "finish registering" nudge went out the morning after the session;
//   4. moving a session left its queued reminders at the old times and date.
import { describe, it, expect, vi, beforeEach } from "vitest";
import { readFileSync } from "node:fs";
import { evaluateConditions, capScope, sendTimeVerdict, type ApiRule } from "../apirules";
import { planRetime, parseRetime, type QueuedRow } from "../ruleretime";

const read = (p: string) => readFileSync(`${process.cwd()}/${p}`, "utf8");
const H = 3600e3;
const SESSION = Date.parse("2026-12-13T14:30:00Z");   // Sun 13 Dec, 8 PM IST

function rule(over: Partial<ApiRule>): ApiRule {
  return {
    id: "r", campaignId: null, name: "r", active: true, eventKey: "mc_verified", conditions: [], templateName: "t",
    languageCode: "en", variables: [], headerImageUrl: null, delayValue: 0, delayUnit: "minutes", windowStartHour: null,
    windowEndHour: null, frequencyCapHours: 72, channelId: null, anchorField: null, anchorDirection: null, recheckAtSend: false,
    headerImageMode: "creative", creativeSet: "masterclass", creativeRefField: "mc_session_id", tenantId: "t1", createdAt: "", ...over,
  };
}
const r48 = rule({ id: "r48", name: "48h", delayValue: 48, delayUnit: "hours", anchorField: "mc_session_at", anchorDirection: "before",
  variables: ["{{contact.name}}", "{{payload.mc_session_title}}", "{{payload.mc_session_date}}"] });
const r1 = rule({ id: "r1", name: "1h", delayValue: 1, delayUnit: "hours", anchorField: "mc_session_at", anchorDirection: "before",
  variables: ["{{contact.name}}", "{{payload.mc_session_date}}"] });
const confirm = rule({ id: "rc", name: "confirmed", delayValue: 1, frequencyCapHours: 24, variables: ["{{contact.name}}", "{{payload.mc_session_date}}"] });
const thanks = rule({ id: "rt", name: "thanks", eventKey: "mc_attended", delayValue: 30, anchorField: null });
const rules = new Map([r48, r1, confirm, thanks].map(r => [r.id, r]));

describe("3. a condition that the session is still ahead", () => {
  const cond = [{ source: "payload" as const, key: "mc_session_at", op: "in_future" as const, value: "" }];
  it("holds before the session and fails once it has started", () => {
    const payload = { mc_session_at: new Date(SESSION).toISOString() };
    expect(evaluateConditions(cond, { payload, contact: null, now: SESSION - H }).pass).toBe(true);
    expect(evaluateConditions(cond, { payload, contact: null, now: SESSION + 60e3 })).toEqual({ pass: false, failed: "payload.mc_session_at is still ahead" });
  });
  it("a missing or unreadable time never passes", () => {
    expect(evaluateConditions(cond, { payload: {}, contact: null }).pass).toBe(false);
    expect(evaluateConditions(cond, { payload: { mc_session_at: "soon" }, contact: null }).pass).toBe(false);
  });
  it("is checked again when the nudge comes due: registered the evening of the session → not sent the next morning", () => {
    const nudge = rule({ eventKey: "mc_registered", recheckAtSend: true, conditions: cond, delayValue: 2, delayUnit: "hours", windowStartHour: 9, windowEndHour: 21 });
    const payload = { mc_session_at: new Date(SESSION).toISOString() };
    expect(evaluateConditions(nudge.conditions, { payload, contact: null, now: SESSION - H }).pass).toBe(true);   // queued at 7 PM
    expect(sendTimeVerdict(nudge, payload, null, SESSION + 13 * H)).toEqual({ status: "cancelled", detail: "condition no longer holds: payload.mc_session_at is still ahead" });
  });
  it("the rule editor offers it and hides the value box for it", () => {
    // Since 27 Nov the editor is the simple dropdown panel (rule-editor.tsx).
    expect(read("src/lib/rulesimple.ts")).toContain('in_future: "is still ahead"');
    expect(read("src/components/rule-editor.tsx")).toContain('c.op !== "exists" && c.op !== "in_future" && c.source !== "contact_tag"');
  });
});

describe("2. the frequency cap counts sends about the same occasion only", () => {
  it("a session reminder is capped per session time; a creative rule per round", () => {
    expect(capScope(r48, { mc_session_at: "2026-12-13T14:30:00.000Z", mc_session_id: "w14" })).toEqual({ field: "mc_session_at", value: "2026-12-13T14:30:00.000Z" });
    expect(capScope(confirm, { mc_session_id: "w14" })).toEqual({ field: "mc_session_id", value: "w14" });
  });
  it("no occasion → capped over every send, as before", () => {
    expect(capScope(rule({ headerImageMode: "fixed", anchorField: null }), { mc_session_id: "w14" })).toBeNull();
    expect(capScope(confirm, {})).toBeNull();
  });
  it("a field that is not a plain name never reaches the database filter", () => {
    expect(capScope(rule({ anchorField: "a,b" }), { "a,b": "x" })).toBeNull();
    expect(capScope(rule({ anchorField: "x->>y" }), { "x->>y": "1" })).toBeNull();
  });
  it("processEvent filters the cap by it", () => {
    const src = read("src/lib/apirules.ts");
    expect(src).toContain("const scope = capScope(rule, payload);");
    expect(src).toContain("capQuery = capQuery.eq(`payload->>${scope.field}`, scope.value);");
  });
});

describe("1. broadcasts leave the day's room for automatic messages", () => {
  const h = vi.hoisted(() => ({ count: 0 as number | null, error: null as unknown, filters: [] as unknown[][] }));
  vi.mock("../supabase", () => ({
    db: () => ({ from: () => {
      const q: Record<string, unknown> = {};
      for (const m of ["select", "in", "lt", "eq"]) q[m] = (...a: unknown[]) => { h.filters.push([m, ...a]); return q; };
      q.then = (ok: (v: unknown) => unknown) => Promise.resolve({ count: h.count, error: h.error }).then(ok);
      return q;
    } }),
  }));
  vi.mock("../tenantfilter", () => ({ ownRows: (q: unknown) => q }));
  beforeEach(() => { h.count = 0; h.error = null; h.filters = []; });

  it("reserves every rule message due before the day ends, plus 5% for ones queued later today", async () => {
    const { automationReserve } = await import("../automationreserve");
    h.count = 1200;
    expect(await automationReserve(5000, new Date("2026-12-13T08:00:00Z"))).toBe(1450);
    expect(h.filters).toContainEqual(["in", "status", ["pending", "sending"]]);
    // The business's day ends at midnight IST: 13 Dec 18:30 UTC.
    expect(h.filters).toContainEqual(["lt", "send_after", "2026-12-13T18:30:00.000Z"]);
  });
  it("a failed count still keeps the share", async () => {
    const { automationReserve } = await import("../automationreserve");
    h.error = { message: "boom" };
    expect(await automationReserve(5000)).toBe(250);
  });
  it("the broadcast drain subtracts it; the rule drain does not", () => {
    expect(read("src/lib/campaign.ts")).toContain("const headroom = Math.max(0, cap - (await dailySentCount()) - reserve);");
    expect(read("src/lib/apirules.ts")).not.toContain("automationReserve");
  });
});

describe("4. moving a session re-times what is queued for it", () => {
  const OLD = new Date(SESSION).toISOString();
  const NEW = new Date(SESSION + 48 * H).toISOString();
  const set = { mc_session_at: NEW, mc_session_date: "Tue, 15 December 2026" };
  const base = { mc_session_id: "w14", mc_session_at: OLD, mc_session_date: "Sun, 13 December 2026", mc_session_title: "AI", mc_join_url: "https://z/1" };
  const row = (id: string, ruleId: string, phone: string, over: Partial<QueuedRow> = {}): QueuedRow => ({
    id, rule_id: ruleId, phone, recipient_name: "Asha", variables: ["Asha", "AI", "Sun, 13 December 2026"], payload: base,
    send_after: new Date(SESSION - 48 * H).toISOString(), status: "pending", ...over,
  });

  it("a pending reminder moves with the session and gets the new date; a name stays as queued", () => {
    const plan = planRetime([row("a", "r48", "91p1")], rules, { field: "mc_session_id", value: "w14", set }, SESSION - 72 * H);
    const u = plan.find(a => a.kind === "update")!;
    expect(u).toMatchObject({ kind: "update", id: "a", sendAfter: new Date(SESSION).toISOString() });
    expect((u as { variables: string[] }).variables).toEqual(["Asha", "AI", "Tue, 15 December 2026"]);
    expect((u as { payload: Record<string, string> }).payload.mc_session_at).toBe(NEW);
  });
  it("moved earlier so a reminder's moment has passed → skipped with the reason", () => {
    const earlier = { mc_session_at: new Date(SESSION - 24 * H).toISOString() };
    const plan = planRetime([row("a", "r48", "91p1")], rules, { field: "mc_session_id", value: "w14", set: earlier }, SESSION - 30 * H);
    expect(plan[0]).toMatchObject({ kind: "skip", id: "a" });
    expect((plan[0] as { detail: string }).detail).toMatch(/^occasion moved: too late/);
  });
  it("moved later: the 48-hour reminder the old time ruled out is queued now", () => {
    // Verified 30 h before the OLD time: only the 1-hour reminder was queued.
    const plan = planRetime([row("b", "r1", "91p2", { send_after: new Date(SESSION - H).toISOString() })], rules, { field: "mc_session_id", value: "w14", set }, SESSION - 30 * H);
    const add = plan.find(a => a.kind === "add");
    expect(add).toMatchObject({ kind: "add", ruleId: "r48", phone: "91p2", sendAfter: new Date(SESSION).toISOString() });
    expect(plan.filter(a => a.kind === "add").map(a => (a as { ruleId: string }).ruleId)).toEqual(["r48"]);   // not the 1h again, not a rule on another event
  });
  it("sent messages are history; a message not timed from the session keeps its time", () => {
    const sent = row("s", "r48", "91p3", { status: "sent" });
    const conf = row("c", "rc", "91p3", { send_after: "2026-12-10T08:31:00.000Z", variables: ["Asha", "Sun, 13 December 2026"] });
    const plan = planRetime([sent, conf], rules, { field: "mc_session_id", value: "w14", set }, SESSION - 72 * H);
    expect(plan.some(a => "id" in a && a.id === "s")).toBe(false);
    expect(plan.find(a => "id" in a && a.id === "c")).toMatchObject({ kind: "update", sendAfter: "2026-12-10T08:31:00.000Z", variables: ["Asha", "Tue, 15 December 2026"] });
  });
  it("a reminder whose conditions fail is not added (no Zoom link → no link reminder)", () => {
    const withCond = new Map(rules); withCond.set("r48", { ...r48, conditions: [{ source: "payload", key: "mc_join_url", op: "exists", value: "" }] });
    const noLink = row("b", "r1", "91p4", { payload: { ...base, mc_join_url: "" } });
    expect(planRetime([noLink], withCond, { field: "mc_session_id", value: "w14", set }, SESSION - 30 * H).some(a => a.kind === "add")).toBe(false);
  });
  it("the request is checked: plain field names, new values only, the occasion field never rewritten", () => {
    expect(parseRetime({ field: "mc_session_id", value: "w14", set }).ok).toBe(true);
    expect(parseRetime({ field: "payload->>x", value: "w14", set }).ok).toBe(false);
    expect(parseRetime({ field: "mc_session_id", value: "", set }).ok).toBe(false);
    expect(parseRetime({ field: "mc_session_id", value: "w14", set: {} }).ok).toBe(false);
    expect(parseRetime({ field: "mc_session_id", value: "w14", set: { mc_session_id: "other" } }).ok).toBe(false);
    expect(parseRetime({ field: "mc_session_id", value: "w14", set: { "a b": "x" } }).ok).toBe(false);
  });
  it("the endpoint takes the business from the key, and every read is the business's own", () => {
    const route = read("src/app/api/events/retime/route.ts");
    expect(route).toContain('export const POST = keyScoped("events"');
    const lib = read("src/lib/ruleretime.ts");
    expect(lib).toContain('ownRows(db().from("wa_rule_sends")');
    expect(lib).toContain('ownRows(db().from("wa_api_rules")');
    expect(lib).toContain('.eq("status", "pending")');
  });
});

describe("the drain records the real reason a message was held", () => {
  it("not always \"opted out\"", () => {
    const src = read("src/lib/apirules.ts");
    expect(src).not.toContain('await finish("skipped", "opted out")');
    expect(src).toContain('r.skipReasons[0]?.replace(/^\\d+\\s+/, "")');
  });
});

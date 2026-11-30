// What people did after a broadcast (30 Nov): registered, verified, ordered.
// Counted per person, from the moment the message reached THEM, for 7 days.
// What counts is set per TEMPLATE (an invite counts sign-ups, a reminder counts
// attendance, a fee reminder counts nothing), and one broadcast can override it.
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import {
  eventSource, eventRow, reachedAt, campaignResults, parseResultEvents, parseResultMap, resolveResultChoice, nextResultSettings,
  RESULT_WINDOW_DAYS, type ContactEvent, type ResultChoice,
} from "../contactevents";
import type { LogRow } from "../campaignrecipients";

const read = (p: string) => readFileSync(`${process.cwd()}/${p}`, "utf8");
const log = (phone: string, status: string, sent_at: string | null, campaign_id = "c1"): LogRow =>
  ({ campaign_id, phone, recipient_name: null, status, error_detail: null, sent_at, delivered_at: null, read_at: null });
const choice = (events: { event: string; label: string }[], from: ResultChoice["from"] = "template"): ResultChoice => ({ events, from, template: "tpl" });
const ev = (phone10: string, event: string, occurredAt: string, source: string | null = null): ContactEvent =>
  ({ phone10, event, occurredAt, source });

describe("source of an event", () => {
  it("reads UTM fields, whatever their prefix", () => {
    expect(eventSource({ mc_utm_source: "whatsapp", mc_utm_campaign: "past_registrants", mc_city: "Pune" })).toBe("whatsapp / past_registrants");
    expect(eventSource({ utm_source: "facebook" })).toBe("facebook");
    expect(eventSource({ name: "x" })).toBeNull();
    expect(eventSource({ utm_source: "  " })).toBeNull();
  });
  it("is short", () => {
    expect(eventSource({ utm_source: "a".repeat(300) })!.length).toBeLessThanOrEqual(120);
  });
});

describe("what is kept from an event", () => {
  const at = "2026-11-30T10:00:00.000Z";
  it("only the business, phone, event, time and source: no names, emails or links", () => {
    const row = eventRow("t1", "mc_registered", "+91 98000 00001", { name: "A", email: "a@b.c", mc_join_url: "https://z", mc_utm_source: "whatsapp" }, at);
    expect(row).toEqual({ tenant_id: "t1", phone10: "9800000001", event: "mc_registered", occurred_at: at, source: "whatsapp", origin: "api" });
  });
  it("nothing without a business, a real phone or an event name", () => {
    expect(eventRow(null, "mc_registered", "919800000001", {}, at)).toBeNull();
    expect(eventRow("t1", "mc_registered", "12345", {}, at)).toBeNull();
    expect(eventRow("t1", "  ", "919800000001", {}, at)).toBeNull();
  });
});

describe("when a broadcast reached each person", () => {
  it("their first send that went out; failed or skipped people were not reached", () => {
    const m = reachedAt([
      log("919800000001", "failed", "2026-11-28T05:00:00Z"),
      log("919800000001", "read", "2026-11-30T05:00:00Z", "retry"),
      log("919800000002", "delivered", "2026-11-28T06:00:00Z"),
      log("919800000002", "sent", "2026-11-28T04:00:00Z"),
      log("919800000003", "failed", "2026-11-28T05:00:00Z"),
      log("919800000004", "skipped", null),
    ]);
    expect(Object.fromEntries(m)).toEqual({ "9800000001": "2026-11-30T05:00:00Z", "9800000002": "2026-11-28T04:00:00Z" });
  });
});

describe("results", () => {
  const reached = new Map([["9800000001", "2026-11-28T05:00:00Z"], ["9800000002", "2026-11-29T05:00:00Z"], ["9800000003", "2026-11-28T05:00:00Z"]]);
  const events = [
    ev("9800000001", "mc_registered", "2026-11-28T06:00:00Z", "whatsapp / past_registrants"),
    ev("9800000001", "mc_registered", "2026-11-28T07:00:00Z", "whatsapp / past_registrants"),   // twice = once
    ev("9800000001", "mc_verified", "2026-11-28T06:05:00Z"),
    ev("9800000002", "mc_registered", "2026-11-29T04:00:00Z", "facebook"),                      // before it reached them
    ev("9800000003", "mc_registered", "2026-12-04T05:00:00Z", "facebook"),                      // day 6: counts
    ev("9800000003", "mc_verified", "2026-12-06T05:00:01Z"),                                    // after 7 days
    ev("9800000009", "mc_registered", "2026-11-28T06:00:00Z"),                                  // never got it
  ];
  it("counts each reached person once per event, within the window after their own send", () => {
    expect(RESULT_WINDOW_DAYS).toBe(7);
    const r = campaignResults(reached, events, choice([{ event: "mc_registered", label: "Registered" }, { event: "mc_verified", label: "Verified (OTP)" }]));
    expect(r.reached).toBe(3);
    expect(r.results.map(x => [x.event, x.label, x.people])).toEqual([["mc_registered", "Registered", 2], ["mc_verified", "Verified (OTP)", 1]]);
    expect(r.results[0].bySource).toEqual([{ source: "facebook", people: 1 }, { source: "whatsapp / past_registrants", people: 1 }]);
    expect([r.from, r.template]).toEqual(["template", "tpl"]);
  });
  it("with nothing chosen, nothing is counted: an unrelated event is not a result", () => {
    const r = campaignResults(reached, events, choice([], "none"));
    expect(r.results).toEqual([]);
    expect(r.from).toBe("none");
  });
  it("a chosen event nobody did still shows, as 0", () => {
    const r = campaignResults(reached, events, choice([{ event: "order_paid", label: "Paid" }]));
    expect(r.results).toEqual([{ event: "order_paid", label: "Paid", people: 0, bySource: [] }]);
  });
  it("unknown sources group as 'Not known'", () => {
    const r = campaignResults(reached, events, choice([{ event: "mc_verified", label: "Verified" }]));
    expect(r.results[0].bySource).toEqual([{ source: "Not known", people: 1 }]);
  });
});

describe("the chosen results setting", () => {
  it("keeps up to 6 valid events with a label, in order, once each", () => {
    expect(parseResultEvents([{ event: "mc_registered", label: " Registered " }, { event: "mc_registered", label: "dup" }, { event: "bad name!", label: "x" }, { event: "mc_verified", label: "" }, "junk"]))
      .toEqual([{ event: "mc_registered", label: "Registered" }, { event: "mc_verified", label: "Mc verified" }]);
    expect(parseResultEvents(Array.from({ length: 9 }, (_, i) => ({ event: `e${i}`, label: "" })))).toHaveLength(6);
    expect(parseResultEvents(null)).toEqual([]);
  });
});

describe("what counts, per template and per broadcast", () => {
  const REG = [{ event: "mc_registered", label: "Registered" }];
  const ATT = [{ event: "mc_attended", label: "Attended" }];
  const templates = { mc_next_session_invite: REG, fee_installment_reminder: [] };
  const broadcasts = { "series:retry-a8b764942364": ATT, "c-off": [] };
  it("a broadcast's own choice wins, then its template's, else nothing", () => {
    expect(resolveResultChoice("mc_next_session_invite", "series:retry-a8b764942364", templates, broadcasts)).toEqual({ events: ATT, from: "broadcast", template: "mc_next_session_invite" });
    expect(resolveResultChoice("mc_next_session_invite", "c-new", templates, broadcasts)).toEqual({ events: REG, from: "template", template: "mc_next_session_invite" });
    expect(resolveResultChoice("mc_next_session_invite", "c-off", templates, broadcasts)).toEqual({ events: [], from: "broadcast", template: "mc_next_session_invite" });
    expect(resolveResultChoice("fee_installment_reminder", "f1", templates, broadcasts)).toEqual({ events: [], from: "template", template: "fee_installment_reminder" });
    expect(resolveResultChoice("offer_sale", "o1", templates, broadcasts)).toEqual({ events: [], from: "none", template: "offer_sale" });
  });
  it("saving for the template, for one broadcast, or going back to the template", () => {
    const t = nextResultSettings({ templates: {}, broadcasts: { b1: ATT } }, { apply: "template", template: "tpl", scopeKey: "b1", events: REG });
    expect(t).toEqual({ templates: { tpl: REG }, broadcasts: { b1: ATT } });
    const b = nextResultSettings(t, { apply: "broadcast", template: "tpl", scopeKey: "b2", events: [] });
    expect(b.broadcasts).toEqual({ b1: ATT, b2: [] });
    const r = nextResultSettings(b, { apply: "reset", template: "tpl", scopeKey: "b1", events: [] });
    expect(r.broadcasts).toEqual({ b2: [] });
    expect(r.templates).toEqual({ tpl: REG });
  });
  it("keeps at most 300 broadcast choices, dropping the oldest", () => {
    let cur = { templates: {}, broadcasts: {} as Record<string, typeof REG> };
    for (let i = 0; i < 305; i++) cur = nextResultSettings(cur, { apply: "broadcast", template: "tpl", scopeKey: `b${i}`, events: REG });
    expect(Object.keys(cur.broadcasts)).toHaveLength(300);
    expect(cur.broadcasts.b0).toBeUndefined();
    expect(cur.broadcasts.b304).toEqual(REG);
  });
  it("reads a stored map safely: bad keys and bad events dropped, an empty list kept as 'none'", () => {
    expect(parseResultMap({ ok_tpl: [{ event: "mc_verified", label: "Verified" }], none_tpl: [], "bad key!": REG, junk: "x" }))
      .toEqual({ ok_tpl: [{ event: "mc_verified", label: "Verified" }], none_tpl: [] });
    expect(parseResultMap(null)).toEqual({});
    expect(parseResultMap([1, 2])).toEqual({});
  });
});

describe("wiring", () => {
  it("every real event is recorded, never for a dry run, never failing the event", () => {
    const src = read("src/lib/apirules.ts");
    expect(src).toContain('if (!params.dryRun) await recordContactEvent(params.event.trim(), params.phone, (params.payload ?? {}) as Record<string, unknown>);');
    const lib = read("src/lib/contactevents.ts");
    expect(lib).toContain("const row = eventRow(aiTenantId(), event, phone, payload, new Date().toISOString());");
  });
  it("results read only this business's events", () => {
    expect(read("src/lib/contactevents.ts")).toContain('ownRows(db().from("wa_contact_events").select("phone10, event, occurred_at, source"))');
  });
  it("the campaign page gets results; choosing them is for admins", () => {
    expect(read("src/app/api/admin/campaigns/[id]/funnel/route.ts")).toContain("loadCampaignResults(logRows, await resultChoiceFor(scope.key, scope.info.templateName))");
    const r = read("src/app/api/admin/campaign-results/route.ts");
    expect(r).toContain("if (!(await requireAdmin()))");
    expect(r).toContain('featureGate("broadcast_insights")');
    // The template comes from the campaign on the server, never from the request.
    expect(r).toContain("template: scope.info.templateName");
    expect(r).not.toMatch(/body\.template/);
    expect(read("src/lib/campaignscope.ts")).toContain("key: `series:${key}`,");
  });
  it("the campaign page shows Results, says when clicks are not tracked, and chooses in an overlay", () => {
    const page = read("src/app/admin/page.tsx");
    expect(page).toContain("<CampaignResultsCard campaignId={detailId} results={stats.results} clicked={stats.clicked} clickTracking={stats.info.clickTracking}");
    expect(page).toContain("Not tracked: this template has no tracked link button");
    expect(page).toContain('<Modal open={choosing} onClose={() => setChoosing(false)} size="sm" title="Choose results"');
    expect(page).toContain("Every broadcast that uses this template");
    expect(page).toContain("Only this broadcast");
  });
  it("the table is tenant-isolated and a rerun adds nothing", () => {
    const sql = read("supabase/migrations/0135_contact_events.sql");
    expect(sql).toContain("enable row level security");
    expect(sql).toContain("unique (tenant_id, phone10, event, occurred_at)");
  });
});

describe("results never break the campaign page", () => {
  it("an unreadable setting reads as 'not tracked'", async () => {
    const { vi } = await import("vitest");
    vi.resetModules();
    vi.doMock("../store", () => ({ getSetting: () => { throw new Error("settings down"); } }));
    const { resultChoiceFor } = await import("../contactevents");
    await expect(resultChoiceFor("c1", "tpl")).resolves.toEqual({ events: [], from: "none", template: "tpl" });
    vi.doUnmock("../store");
  });
});

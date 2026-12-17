// The saved copy of what the CRM says about a person.
//
// Deciding who the AI answers needs the CRM on every message, and asking
// LeadSquared every time would burn its rate limit (hit on 9 Dec 2026). So the
// answer is kept for a few hours. What matters, and is pinned here:
//   · a fresh copy is used; an old one is refreshed;
//   · a copy that lacks a field a rule now needs is refreshed, not trusted;
//   · after a failed lookup we wait before asking again, instead of hammering;
//   · while the CRM is unreachable an older copy still answers, up to a limit —
//     past it the person is "unknown", and rules that need the CRM are skipped.
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { cachePlan, usableCopy, CRM_FRESH_MS, CRM_RETRY_MS, CRM_STALE_OK_MS, type CrmCacheRow } from "@/lib/crmlookup";
import { pickLeadFields, CRM_CORE_FIELDS } from "@/lib/leadsquared";
import { ERASE_STEPS } from "@/lib/personerase";

const NOW = Date.UTC(2026, 11, 17, 12, 0, 0);
const row = (p: Partial<CrmCacheRow> = {}): CrmCacheRow => ({
  leads: [{ ProspectStage: "Enrolled" }], fields: ["ProspectStage"], ok: true, checkedAt: NOW - 60_000, failedAt: null, ...p,
});

describe("when to ask the CRM again", () => {
  it("nothing saved → ask", () => {
    expect(cachePlan(null, ["ProspectStage"], NOW)).toBe("ask");
  });
  it("a fresh copy that covers the fields → use it", () => {
    expect(cachePlan(row(), ["ProspectStage"], NOW)).toBe("use");
  });
  it("an old copy → ask", () => {
    expect(cachePlan(row({ checkedAt: NOW - CRM_FRESH_MS - 1 }), ["ProspectStage"], NOW)).toBe("ask");
  });
  it("a copy missing a field a rule now reads → ask, even if fresh", () => {
    expect(cachePlan(row(), ["ProspectStage", "mx_Lead_Score"], NOW)).toBe("ask");
  });
  it("a recent failure → wait rather than hammer the CRM", () => {
    expect(cachePlan(row({ failedAt: NOW - 60_000, checkedAt: NOW - CRM_FRESH_MS - 1 }), ["ProspectStage"], NOW)).toBe("wait");
    expect(cachePlan(row({ failedAt: NOW - CRM_RETRY_MS - 1, checkedAt: NOW - CRM_FRESH_MS - 1 }), ["ProspectStage"], NOW)).toBe("ask");
  });
  it("a failure older than the last good answer does not hold anything back", () => {
    expect(cachePlan(row({ failedAt: NOW - 120_000, checkedAt: NOW - 60_000 }), ["ProspectStage"], NOW)).toBe("use");
  });
});

describe("what an older copy can still answer", () => {
  it("a good copy within the limit answers while the CRM is down", () => {
    expect(usableCopy(row({ checkedAt: NOW - CRM_STALE_OK_MS + 60_000 }), ["ProspectStage"], NOW)).toEqual({ ok: true, leads: [{ ProspectStage: "Enrolled" }] });
  });
  it("past the limit, or never good, or missing a field → nothing", () => {
    expect(usableCopy(row({ checkedAt: NOW - CRM_STALE_OK_MS - 1 }), ["ProspectStage"], NOW)).toBeNull();
    expect(usableCopy(row({ ok: false }), ["ProspectStage"], NOW)).toBeNull();
    expect(usableCopy(row(), ["mx_Lead_Score"], NOW)).toBeNull();
    expect(usableCopy(null, ["ProspectStage"], NOW)).toBeNull();
  });
});

describe("what is kept from a CRM record", () => {
  it("only the fields the rules read, plus id, stage and owner; blanks left out", () => {
    const lead = { ProspectID: "p1", ProspectStage: "Enrolled", OwnerIdEmailAddress: "o@x.com", FirstName: "A", EmailAddress: "a@b.c", mx_City: "null", mx_Lead_Score: "Hot" };
    expect(pickLeadFields(lead, ["mx_Lead_Score", "mx_City"])).toEqual({ ProspectID: "p1", ProspectStage: "Enrolled", OwnerIdEmailAddress: "o@x.com", mx_Lead_Score: "Hot" });
    expect(CRM_CORE_FIELDS).toEqual(["ProspectID", "ProspectStage", "OwnerIdEmailAddress"]);
  });
  it("reads LeadSquared's other record shape too", () => {
    const lead = { LeadPropertyList: [{ Attribute: "ProspectStage", Value: "Hot" }, { Attribute: "ProspectID", Value: "p2" }] };
    expect(pickLeadFields(lead, [])).toEqual({ ProspectID: "p2", ProspectStage: "Hot" });
  });
});

describe("the saved copy is personal data", () => {
  it("one-person erase removes it", () => {
    expect(ERASE_STEPS).toContainEqual({ table: "wa_crm_lookups", column: "phone10", key: "last10" });
  });
  it("the table is per business, keyed by the last ten digits, and isolated", () => {
    const sql = readFileSync("supabase/migrations/0138_crm_lookups.sql", "utf8");
    expect(sql).toMatch(/create table if not exists wa_crm_lookups/);
    expect(sql).toMatch(/primary key \(tenant_id, phone10\)/);
    expect(sql).toMatch(/enable row level security/);
  });
});

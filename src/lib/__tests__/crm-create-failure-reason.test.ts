// When LeadSquared refuses to create a lead, its reason is kept, and pushes
// that gave up can be tried again.
//
// On 23 and 31 Oct two WhatsApp leads failed to reach LeadSquared eight times
// each. The create answered a bare null, so the queue recorded only a guess
// ("Lead.Capture rejected / LSQ keys?") and the status bar said "4 gave up"
// with no reason and no way to retry. Numbers here are synthetic.
import { describe, it, expect, vi, beforeEach } from "vitest";

const h = vi.hoisted(() => ({
  capture: { status: 500, body: "" },
  updates: [] as { table: string; patch: Record<string, unknown>; filters: [string, unknown][] }[],
}));

vi.mock("../supabase", () => {
  const db = () => ({
    from: (table: string) => {
      const filters: [string, unknown][] = [];
      let patch: Record<string, unknown> | null = null;
      const q: Record<string, unknown> = {
        select: () => q, eq: (k: string, v: unknown) => { filters.push([k, v]); return q; },
        order: () => q, limit: () => q, maybeSingle: async () => ({ data: null, error: null }),
        update: (p: Record<string, unknown>) => { patch = p; return q; },
        upsert: async () => ({ error: null }),
        then: (ok: (x: unknown) => unknown) => {
          if (patch) h.updates.push({ table, patch, filters: [...filters] });
          return Promise.resolve(ok({ data: patch ? [{ id: "r1" }, { id: "r2" }] : [], error: null }));
        },
      };
      return q;
    },
  });
  return { db, serviceDb: db };
});
vi.mock("../errors", () => ({ errorMessage: (e: unknown) => (e instanceof Error ? e.message : String(e)) }));

const ENV = { ...process.env };
beforeEach(() => {
  vi.resetModules();
  process.env = { ...ENV, LSQ_ACCESS_KEY: "a", LSQ_SECRET_KEY: "b", LSQ_API_HOST: "https://api-test.leadsquared.com", LSQ_ACTIVITY_CODE: "210" };
  h.updates = [];
  vi.stubGlobal("fetch", vi.fn(async (url: string) => {
    const u = String(url);
    if (u.includes("Lead.Capture")) return { ok: h.capture.status < 300, status: h.capture.status, text: async () => h.capture.body, json: async () => JSON.parse(h.capture.body) };
    return { ok: true, status: 200, text: async () => "[]", json: async () => [] };   // no lead by phone
  }));
});

describe("why a lead couldn't be created", () => {
  it("keeps LeadSquared's own message, with the number masked", async () => {
    h.capture = { status: 500, body: JSON.stringify({ Status: "Error", ExceptionType: "MXDuplicateEntryException", ExceptionMessage: "A Lead with same Phone Number +91-9821253104 already exists" }) };
    const lsq = await import("../leadsquared");
    expect(await lsq.createOrUpdateLead({ phone: "919821253104", name: "Test Lead" })).toBeNull();
    const why = lsq.leadCreateFailure("919821253104");
    expect(why).toMatch(/^LeadSquared refused the new lead \(HTTP 500\): A Lead with same Phone Number …3104 already exists$/);
    expect(why).not.toContain("9821253104");
  });

  it("keeps a plain-text refusal too, and masks emails", async () => {
    h.capture = { status: 400, body: "Invalid value for EmailAddress: someone@example.com" };
    const lsq = await import("../leadsquared");
    await lsq.createOrUpdateLead({ phone: "919821253104" });
    expect(lsq.leadCreateFailure("+91 98212 53104")).toBe("LeadSquared refused the new lead (HTTP 400): Invalid value for EmailAddress: <email>");
  });

  it("is reported once, then forgotten, so an old reason can't stick to a new failure", async () => {
    h.capture = { status: 500, body: "{}" };
    const lsq = await import("../leadsquared");
    await lsq.createOrUpdateLead({ phone: "919821253104" });
    lsq.leadCreateFailure("919821253104");
    expect(lsq.leadCreateFailure("919821253104")).toBe("LeadSquared gave no reason");
  });
});

describe("a lead LeadSquared stored with +91 in front of a foreign number", () => {
  // The real case: a Pakistani WhatsApp number (+92 3xx…) saved by another
  // tool as "+91-923…". The usual lookups miss it; Capture refuses a duplicate.
  const FOREIGN = "923001234567";
  const lookups: string[] = [];
  beforeEach(() => {
    lookups.length = 0;
    vi.stubGlobal("fetch", vi.fn(async (url: string) => {
      const u = new URL(String(url));
      if (u.pathname.endsWith("RetrieveLeadByPhoneNumber")) {
        const phone = u.searchParams.get("phone") ?? "";
        lookups.push(phone);
        const leads = phone === `91${FOREIGN}` ? [{ ProspectID: "existing-lead" }] : [];
        return { ok: true, status: 200, text: async () => JSON.stringify(leads), json: async () => leads };
      }
      return { ok: true, status: 200, text: async () => "[]", json: async () => [] };
    }));
  });

  it("is found by asking for 91 + the full number, after the usual forms", async () => {
    const lsq = await import("../leadsquared");
    expect(await lsq.getLeadIdByPhone(FOREIGN)).toBe("existing-lead");
    expect(lookups).toEqual([`+${FOREIGN}`, FOREIGN, "+3001234567", "3001234567", `91${FOREIGN}`]);
  });

  it("an Indian number found the normal way never pays for the extra lookup", async () => {
    vi.stubGlobal("fetch", vi.fn(async (url: string) => {
      const phone = new URL(String(url)).searchParams.get("phone") ?? "";
      lookups.push(phone);
      const leads = phone === "+919821253104" ? [{ ProspectID: "lead-in" }] : [];
      return { ok: true, status: 200, text: async () => JSON.stringify(leads), json: async () => leads };
    }));
    const lsq = await import("../leadsquared");
    expect(await lsq.getLeadIdByPhone("919821253104")).toBe("lead-in");
    expect(lookups).toEqual(["+919821253104"]);
  });
});

describe("trying the pushes that gave up again", () => {
  it("puts every dead push back in the queue, due now, with a fresh attempt budget", async () => {
    const lsq = await import("../leadsquared");
    const before = Date.now();
    expect(await lsq.retryDeadCrmSync()).toEqual({ requeued: 2 });
    const u = h.updates.find(x => x.table === "wa_crm_sync")!;
    expect(u.filters).toEqual([["status", "dead"]]);
    expect(u.patch).toMatchObject({ status: "pending", attempts: 0 });
    expect(new Date(String(u.patch.next_attempt_at)).getTime()).toBeGreaterThanOrEqual(before - 1000);
  });

  it("the status bar offers it, instead of a dead-end count", async () => {
    const { readFileSync } = await import("node:fs");
    const page = readFileSync(`${process.cwd()}/src/app/admin/page.tsx`, "utf8");
    expect(page).toContain("Retry ${h.dead} that gave up");
    expect(page).not.toMatch(/\{h\.dead\} gave up<\/span>/);
    const route = readFileSync(`${process.cwd()}/src/app/api/admin/crm/health/route.ts`, "utf8");
    expect(route).toMatch(/retryDeadCrmSync\(\)/);
  });
});

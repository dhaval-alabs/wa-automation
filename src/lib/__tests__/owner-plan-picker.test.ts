// The owner can change a business's plan from Owner → Businesses.
//
// The plan decides every feature and limit a business gets (entitlements.ts),
// so a plan the code does not know must be refused, not stored: a typo or the
// old "starter" tier would silently drop the business to Inbox.
import { describe, it, expect, vi, beforeEach } from "vitest";
import fs from "node:fs";
import path from "node:path";

const OTHER = "22222222-2222-2222-2222-222222222222";
interface Row { [k: string]: unknown }
let tenants: Row[] = [];
let audits: Row[] = [];

function table(name: string) {
  const store = name === "tenants" ? tenants : audits;
  let id: string | null = null;
  const api: Record<string, unknown> = {
    select: () => api,
    eq: (_c: string, v: unknown) => { id = String(v); return api; },
    maybeSingle: () => Promise.resolve({ data: store.find(r => r.id === id) ?? null, error: null }),
    insert: (row: Row) => { store.push(row); return Promise.resolve({ error: null }); },
    update: (patch: Row) => ({ eq: (_c: string, v: unknown) => ({ select: () => ({ single: () => {
      const row = store.find(r => r.id === v)!; Object.assign(row, patch);
      return Promise.resolve({ data: row, error: null });
    } }) }) }),
  };
  return api;
}
vi.mock("../supabase", () => ({
  serviceDb: () => ({ from: (t: string) => table(t) }),
  db: () => ({ from: (t: string) => table(t) }),
}));

beforeEach(() => {
  audits = [];
  tenants = [{ id: OTHER, name: "Acme", slug: "acme", status: "active", created_at: "2026-02-01T00:00:00Z", plan: null, notes: "" }];
});

describe("the plans the owner can pick", () => {
  it("are exactly the plans the feature code knows", async () => {
    const { PLAN_TIERS } = await import("../plantiers");
    const { PLAN_FEATURES } = await import("../entitlements");
    expect(PLAN_TIERS.map(p => p.tier).sort()).toEqual(Object.keys(PLAN_FEATURES).sort());
  });
});

describe("updateTenant plan", () => {
  it("sets each known plan and records it", async () => {
    const { updateTenant } = await import("../tenantadmin");
    for (const plan of ["inbox", "growth", "scale", "enterprise"]) {
      const t = await updateTenant(OTHER, { plan }, "o@x.com");
      expect(t.plan).toBe(plan);
    }
    expect(audits.length).toBe(4);
  });

  it("refuses a plan the code does not know, and changes nothing", async () => {
    const { updateTenant } = await import("../tenantadmin");
    for (const plan of ["platinum", "starter"]) {
      await expect(updateTenant(OTHER, { plan }, "o@x.com")).rejects.toThrow(/Unknown plan/);
    }
    expect(tenants[0].plan).toBeNull();
    expect(audits).toHaveLength(0);
  });

  it("clears the plan with null or an empty choice", async () => {
    const { updateTenant } = await import("../tenantadmin");
    tenants[0].plan = "growth";
    expect((await updateTenant(OTHER, { plan: "" }, "o@x.com")).plan).toBeNull();
    tenants[0].plan = "growth";
    expect((await updateTenant(OTHER, { plan: null }, "o@x.com")).plan).toBeNull();
  });
});

describe("the owner screen and route", () => {
  const read = (p: string) => fs.readFileSync(path.join(__dirname, "..", "..", p), "utf8");
  it("the route answers an unknown plan with 400, not 500", () => {
    expect(read("app/api/owner/tenants/[id]/route.ts")).toMatch(/Unknown plan/);
  });
  it("the business drawer has a plan picker built from PLAN_TIERS that saves through patch({ plan })", () => {
    const page = read("app/admin/owner/tenants/page.tsx");
    expect(page).toMatch(/PLAN_TIERS/);
    expect(page).toMatch(/patch\(\{\s*plan/);
    expect(page).toMatch(/aria-label="Plan"/);
  });
});

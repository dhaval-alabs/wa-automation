// Creating and changing tenants.
//
// This is the first code in Mindbird that WRITES to the register, and two of
// its rules are load-bearing rather than cosmetic:
//
//   • the company's own tenant cannot be suspended. The cron sweep skips a
//     suspended tenant, so suspending the row that runs this portal would stop
//     the company's own broadcasts, drips and follow-ups — from a screen that
//     gives no hint that is what the button does.
//
//   • a slug is refused rather than silently corrected. It is a permanent
//     public identifier, so a tenant who asked for one thing and got another
//     would find out from a URL.
import { describe, it, expect, vi, beforeEach } from "vitest";

const COMPANY = "00000000-0000-0000-0000-000000000001";
const OTHER = "22222222-2222-2222-2222-222222222222";

interface Row { [k: string]: unknown }
let tenants: Row[] = [];
let audits: Row[] = [];
let insertError: { code?: string; message: string } | null = null;

// A Supabase-shaped fake, small enough to read. Only the calls this module
// makes are supported; anything else should fail loudly rather than pass.
function table(name: string) {
  const store = name === "tenants" ? tenants : audits;
  let filterId: string | null = null;
  const api: Record<string, unknown> = {
    select: () => api,
    order: () => api,
    limit: () => Promise.resolve({ data: store.slice(), error: null }),
    eq: (_c: string, v: unknown) => { filterId = String(v); return api; },
    maybeSingle: () => Promise.resolve({ data: store.find(r => r.id === filterId) ?? null, error: null }),
    insert: (row: Row) => {
      if (insertError) return { select: () => ({ single: () => Promise.resolve({ data: null, error: insertError }) }) };
      const saved = { id: `id-${store.length + 1}`, created_at: "2026-09-18T00:00:00Z", ...row };
      store.push(saved);
      const r = { select: () => ({ single: () => Promise.resolve({ data: saved, error: null }) }) };
      return Object.assign(Promise.resolve({ error: null }), r);
    },
    update: (patch: Row) => ({
      eq: (_c: string, v: unknown) => ({
        select: () => ({
          single: () => {
            const row = store.find(r => r.id === v);
            if (!row) return Promise.resolve({ data: null, error: { message: "not found" } });
            Object.assign(row, patch);
            return Promise.resolve({ data: row, error: null });
          },
        }),
      }),
    }),
  };
  return api;
}

vi.mock("../supabase", () => ({
  serviceDb: () => ({ from: (t: string) => table(t) }),
  db: () => ({ from: (t: string) => table(t) }),
}));

beforeEach(() => {
  insertError = null;
  audits = [];
  tenants = [
    { id: COMPANY, name: "Analytix Labs", slug: "alabs", status: "active", created_at: "2026-01-01T00:00:00Z", plan: null, notes: "" },
    { id: OTHER, name: "Acme", slug: "acme", status: "active", created_at: "2026-02-01T00:00:00Z", plan: "growth", notes: "" },
  ];
});

describe("slug rules", () => {
  it("folds a business name into a usable slug", async () => {
    const { normaliseSlug } = await import("../tenantadmin");
    expect(normaliseSlug("Acme Ltd.")).toBe("acme-ltd");
    expect(normaliseSlug("  Café  Söme  ")).toBe("cafe-some");
    expect(normaliseSlug("A---B")).toBe("a-b");
    expect(normaliseSlug("!!!")).toBe("");
  });

  it("refuses what cannot be a slug, with a reason each time", async () => {
    const { slugProblem } = await import("../tenantadmin");
    expect(slugProblem("")).toMatch(/required/i);
    expect(slugProblem("a")).toMatch(/short/i);
    expect(slugProblem("x".repeat(41))).toMatch(/long/i);
    expect(slugProblem("Acme")).toMatch(/lowercase/i);
    expect(slugProblem("-acme")).toMatch(/lowercase/i);
    expect(slugProblem("acme-")).toMatch(/lowercase/i);
    expect(slugProblem("ac--me")).toMatch(/lowercase/i);
    expect(slugProblem("admin")).toMatch(/reserved/i);
    expect(slugProblem("api")).toMatch(/reserved/i);
  });

  it("accepts an ordinary one", async () => {
    const { slugProblem } = await import("../tenantadmin");
    expect(slugProblem("acme")).toBeNull();
    expect(slugProblem("acme-india-2")).toBeNull();
  });
});

describe("createTenant", () => {
  it("creates a trialing tenant and records who did it", async () => {
    const { createTenant } = await import("../tenantadmin");
    const t = await createTenant({ name: "New Co", slug: "new-co" }, "owner@x.com");
    expect(t.name).toBe("New Co");
    expect(t.status).toBe("trialing");        // not 'active' — nothing has been sold
    expect(audits).toHaveLength(1);
    expect(audits[0].action).toBe("tenant.create");
    expect(audits[0].actor_email).toBe("owner@x.com");
  });

  it("refuses a nameless tenant", async () => {
    const { createTenant } = await import("../tenantadmin");
    await expect(createTenant({ name: "  ", slug: "x-y" }, "o@x.com")).rejects.toThrow(/name is required/i);
  });

  it("names the field when a slug is taken, not the constraint", async () => {
    const { createTenant } = await import("../tenantadmin");
    insertError = { code: "23505", message: 'duplicate key value violates unique constraint "tenants_slug_key"' };
    await expect(createTenant({ name: "Acme Two", slug: "acme" }, "o@x.com"))
      .rejects.toThrow(/slug "acme" is already taken/i);
  });

  it("does not write an audit row when the create failed", async () => {
    // An audit trail that records things which did not happen is worse than none.
    const { createTenant } = await import("../tenantadmin");
    insertError = { code: "23505", message: "dup" };
    await expect(createTenant({ name: "X", slug: "x-co" }, "o@x.com")).rejects.toThrow();
    expect(audits).toHaveLength(0);
  });
});

describe("updateTenant", () => {
  it("applies a change and records the before and after", async () => {
    const { updateTenant } = await import("../tenantadmin");
    const t = await updateTenant(OTHER, { status: "suspended" }, "owner@x.com");
    expect(t.status).toBe("suspended");
    expect(audits[0].action).toBe("tenant.update");
    expect(audits[0].detail).toEqual({ status: { from: "active", to: "suspended" } });
  });

  it("REFUSES to suspend the company's own tenant", async () => {
    // The row that runs this portal. Suspending it stops the company's own
    // scheduled sending, because the cron sweep skips a suspended tenant.
    const { updateTenant } = await import("../tenantadmin");
    await expect(updateTenant(COMPANY, { status: "suspended" }, "o@x.com"))
      .rejects.toThrow(/cannot be suspended/i);
    await expect(updateTenant(COMPANY, { status: "cancelled" }, "o@x.com"))
      .rejects.toThrow(/cannot be suspended/i);
    expect(tenants.find(t => t.id === COMPANY)!.status).toBe("active");
    expect(audits).toHaveLength(0);
  });

  it("still lets the company's own tenant change in harmless ways", async () => {
    // The guard is about stopping sending, not about freezing the row.
    const { updateTenant } = await import("../tenantadmin");
    const t = await updateTenant(COMPANY, { status: "trialing", notes: "ours" }, "o@x.com");
    expect(t.status).toBe("trialing");
    expect(t.notes).toBe("ours");
  });

  it("records nothing for a no-op", async () => {
    // Setting a field to what it already is is not a change, and a trail full
    // of them is a trail nobody reads.
    const { updateTenant } = await import("../tenantadmin");
    await updateTenant(OTHER, { status: "active", plan: "growth" }, "o@x.com");
    expect(audits).toHaveLength(0);
  });

  it("records only the fields that actually changed", async () => {
    const { updateTenant } = await import("../tenantadmin");
    await updateTenant(OTHER, { status: "active", plan: "enterprise", notes: "upgraded" }, "o@x.com");
    expect(Object.keys(audits[0].detail as object).sort()).toEqual(["notes", "plan"]);
  });

  it("refuses an unknown status", async () => {
    const { updateTenant } = await import("../tenantadmin");
    await expect(updateTenant(OTHER, { status: "paused" as never }, "o@x.com")).rejects.toThrow(/unknown status/i);
  });

  it("refuses a tenant that does not exist", async () => {
    const { updateTenant } = await import("../tenantadmin");
    await expect(updateTenant("33333333-3333-3333-3333-333333333333", { notes: "x" }, "o@x.com"))
      .rejects.toThrow(/no such tenant/i);
  });

  it("cannot change the slug, even when one is passed", async () => {
    // The slug is a permanent public identifier: renaming it is a migration,
    // not an edit, and the patch map is what enforces that.
    const { updateTenant } = await import("../tenantadmin");
    await updateTenant(OTHER, { slug: "renamed" } as never, "o@x.com");
    expect(tenants.find(t => t.id === OTHER)!.slug).toBe("acme");
  });
});

describe("the audit trail never breaks the action", () => {
  it("a failed audit write does not undo the change", async () => {
    // The change has already happened. Turning a successful suspension into an
    // error would leave the owner believing it had not taken effect.
    const { updateTenant, recordTenantAudit } = await import("../tenantadmin");
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    audits = new Proxy([], { get() { throw new Error("audit table gone"); } }) as unknown as Row[];
    const t = await updateTenant(OTHER, { status: "grace" }, "o@x.com");
    expect(t.status).toBe("grace");
    await expect(recordTenantAudit("o@x.com", "x", null)).resolves.toBeUndefined();
    expect(spy).toHaveBeenCalled();   // but it is loud
    spy.mockRestore();
  });
});

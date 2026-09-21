// The internal portal must be out of the tenancy switch's blast radius.
//
// On 2026-09-18 enforcement went on in production with a SUPABASE_JWT_SECRET
// that did not match the Supabase project. PostgREST could not verify the
// token, current_tenant() was NULL, every policy compared tenant_id to NULL,
// and every table read back EMPTY. The portal AnalytixLabs runs its business on
// went blank — 2,509 conversations and 22,819 messages all present in the
// database, none of them visible, and NOTHING raised, because RLS denies by
// returning nothing.
//
// So the company no longer goes through the confined client. These tests pin
// both halves of that, and the second half is the one that matters most: the
// isolation customers actually depend on must NOT be weakened to buy this.
import { describe, it, expect, vi, beforeEach } from "vitest";

const SECRET = "s".repeat(48);
const COMPANY = "00000000-0000-0000-0000-000000000001";
const TENANT_B = "22222222-2222-2222-2222-222222222222";
const TENANT_C = "33333333-3333-3333-3333-333333333333";

const h = vi.hoisted(() => ({ preflightOk: true }));

vi.mock("../tenantdb", () => ({
  // Labelled "confined:" so a test can tell exactly which client it got. In the
  // incident this client was the one that could see nothing.
  tenantDb: async (tenantId: string) => ({ __label: `confined:${tenantId}` }),
  tenantToken: async () => "token",
  tenantDbAvailable: () => {
    const v = process.env.SUPABASE_JWT_SECRET?.trim();
    return !!v && v.length >= 32;
  },
  clearTenantDbCache: () => {},
}));
vi.mock("@supabase/supabase-js", () => ({ createClient: () => ({ __label: "service" }) }));
vi.mock("../tenantpreflight", () => ({
  verifyTenantDb: async () =>
    h.preflightOk
      ? { ok: true, role: "authenticated" }
      : { ok: false, reason: "The tenant claim did not reach Postgres", fix: "Check SUPABASE_JWT_SECRET." },
  clearPreflightCache: () => {},
}));

const label = (c: unknown) => (c as { __label: string }).__label;

beforeEach(() => {
  process.env.SUPABASE_JWT_SECRET = SECRET;
  process.env.MINDBIRD_TENANT_DB = "on";
  process.env.NEXT_PUBLIC_SUPABASE_URL = "https://example.supabase.co";
  process.env.SUPABASE_SERVICE_KEY = "service-key";
  h.preflightOk = true;
  vi.resetModules();
});

describe("the company is never confined", () => {
  it("uses the service client even with enforcement fully on", async () => {
    // This single assertion is the incident. Had it held on 2026-09-18 the
    // portal would not have emptied.
    const { withTenantIfEnabled } = await import("../tenantcontext");
    const { db } = await import("../supabase");
    await withTenantIfEnabled(COMPANY, async () => {
      expect(label(db())).toBe("service");
    });
  });

  it("still knows which tenant it is, so secrets and attribution keep working", async () => {
    // Exempting the company from the CLIENT must not exempt it from the
    // CONTEXT: tenantsecrets and explicit tenant_id writes read this.
    const { withTenantIfEnabled, currentTenantId } = await import("../tenantcontext");
    await withTenantIfEnabled(COMPANY, async () => {
      expect(currentTenantId()).toBe(COMPANY);
    });
  });

  it("restores whatever was there afterwards", async () => {
    const { withTenantIfEnabled, currentTenantId } = await import("../tenantcontext");
    await withTenantIfEnabled(COMPANY, async () => { expect(currentTenantId()).toBe(COMPANY); });
    expect(currentTenantId()).toBeNull();
  });

  it("holds across awaits, not just synchronously", async () => {
    const { withTenantIfEnabled } = await import("../tenantcontext");
    const { db } = await import("../supabase");
    await withTenantIfEnabled(COMPANY, async () => {
      await new Promise(r => setTimeout(r, 1));
      expect(label(db())).toBe("service");
      await Promise.all([Promise.resolve(), Promise.resolve()]);
      expect(label(db())).toBe("service");
    });
  });
});

describe("customer isolation is NOT weakened to buy that", () => {
  it("a real tenant still gets a confined client", async () => {
    // The load-bearing one. If exempting the company had been written as "skip
    // the context when enforcement is on", every tenant would silently run on
    // the service client and every customer would see everyone's data — and
    // the company tests above would still pass.
    const { withTenantIfEnabled } = await import("../tenantcontext");
    const { db } = await import("../supabase");
    await withTenantIfEnabled(TENANT_B, async () => {
      expect(label(db())).toBe(`confined:${TENANT_B}`);
    });
  });

  it("keeps two tenants apart while their work overlaps", async () => {
    const { withTenantIfEnabled } = await import("../tenantcontext");
    const { db } = await import("../supabase");
    const seen: string[] = [];
    await Promise.all([
      withTenantIfEnabled(TENANT_B, async () => {
        await new Promise(r => setTimeout(r, 2));
        seen.push(label(db()));
      }),
      withTenantIfEnabled(TENANT_C, async () => {
        seen.push(label(db()));
      }),
    ]);
    expect(seen.sort()).toEqual([`confined:${TENANT_B}`, `confined:${TENANT_C}`]);
  });

  it("does not let a tenant inherit the company's unconfined client", async () => {
    // A company request that goes on to do work for another tenant must hand
    // that work the confined client, not the service one it is holding.
    const { withTenantIfEnabled } = await import("../tenantcontext");
    const { db } = await import("../supabase");
    await withTenantIfEnabled(COMPANY, async () => {
      expect(label(db())).toBe("service");
      await withTenantIfEnabled(TENANT_B, async () => {
        expect(label(db())).toBe(`confined:${TENANT_B}`);
      });
      expect(label(db())).toBe("service");   // and back
    });
  });

  it("runAsTenant still confines the company when asked explicitly", async () => {
    // The exemption is a policy in withTenantIfEnabled, not a hole in the
    // primitive — so the company path can still be exercised on purpose.
    const { runAsTenant } = await import("../tenantcontext");
    const { db } = await import("../supabase");
    await runAsTenant(COMPANY, async () => {
      expect(label(db())).toBe(`confined:${COMPANY}`);
    });
  });
});

describe("with the switch off, nothing changed at all", () => {
  it("is a plain call-through for the company", async () => {
    process.env.MINDBIRD_TENANT_DB = "";
    vi.resetModules();
    const { withTenantIfEnabled, currentTenantId } = await import("../tenantcontext");
    const { db } = await import("../supabase");
    await withTenantIfEnabled(COMPANY, async () => {
      expect(label(db())).toBe("service");
      expect(currentTenantId()).toBeNull();   // no context opened at all
    });
  });

  it("is a plain call-through for a tenant too", async () => {
    process.env.MINDBIRD_TENANT_DB = "";
    vi.resetModules();
    const { withTenantIfEnabled } = await import("../tenantcontext");
    const { db } = await import("../supabase");
    await withTenantIfEnabled(TENANT_B, async () => { expect(label(db())).toBe("service"); });
  });
});

describe("a broken token fails LOUDLY for a tenant, not silently", () => {
  it("refuses to serve a tenant when the preflight says the claim is not arriving", async () => {
    // The whole lesson of 18 Sep. Serving anyway would give this tenant an
    // account that looks empty with no error — the failure nobody noticed.
    h.preflightOk = false;
    vi.resetModules();
    const { withTenantIfEnabled } = await import("../tenantcontext");
    await expect(withTenantIfEnabled(TENANT_B, async () => "served")).rejects.toThrow(
      /Tenant isolation is not working/,
    );
  });

  it("the error names the tenant and how to fix it", async () => {
    h.preflightOk = false;
    vi.resetModules();
    const { withTenantIfEnabled } = await import("../tenantcontext");
    await expect(withTenantIfEnabled(TENANT_B, async () => 1)).rejects.toThrow(/SUPABASE_JWT_SECRET/);
    await expect(withTenantIfEnabled(TENANT_B, async () => 1)).rejects.toThrow(new RegExp(TENANT_B));
  });

  it("fails CLOSED — it must never fall back to the service client", async () => {
    // The tempting "keep the request working" fallback would hand this tenant
    // every other tenant's rows. An outage is recoverable; that is not.
    h.preflightOk = false;
    vi.resetModules();
    const { withTenantIfEnabled } = await import("../tenantcontext");
    const { db } = await import("../supabase");
    let ran = false;
    await withTenantIfEnabled(TENANT_B, async () => { ran = true; return label(db()); }).catch(() => {});
    expect(ran).toBe(false);   // the callback never got a client at all
  });

  it("does NOT block the company, which is what keeps the internal portal up", async () => {
    // A broken secret must not take AnalytixLabs down as collateral.
    h.preflightOk = false;
    vi.resetModules();
    const { withTenantIfEnabled } = await import("../tenantcontext");
    const { db } = await import("../supabase");
    await expect(withTenantIfEnabled(COMPANY, async () => label(db()))).resolves.toBe("service");
  });

  it("does not run the preflight at all while the switch is off", async () => {
    process.env.MINDBIRD_TENANT_DB = "";
    h.preflightOk = false;
    vi.resetModules();
    const { withTenantIfEnabled } = await import("../tenantcontext");
    await expect(withTenantIfEnabled(TENANT_B, async () => "served")).resolves.toBe("served");
  });
});

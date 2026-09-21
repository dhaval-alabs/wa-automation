// The out-of-band tenant context.
//
// The whole point is that db() becomes tenant-confined inside runAsTenant()
// without any call site being edited. Two things therefore have to hold, and
// both fail silently rather than loudly:
//
//   1. the context must SURVIVE every async shape the codebase uses. If it is
//      lost partway through a webhook, db() reverts to the service client, reads
//      start returning other tenants' rows, and writes get attributed by the
//      column default. Nothing can detect that a context which should exist
//      does not.
//
//   2. it must not LEAK past its scope. A context that outlived its callback
//      would confine unrelated later work to the wrong tenant — the same bug
//      pointing the other way.
import { describe, it, expect, vi, beforeEach } from "vitest";

const SECRET = "s".repeat(48);
const A = "00000000-0000-0000-0000-000000000001";
const B = "22222222-2222-2222-2222-222222222222";

// Stand in for the real clients so these tests are about the CONTEXT, not about
// Supabase. Each fake carries a label so a test can say which one db() returned.
vi.mock("../tenantdb", () => ({
  tenantDb: async (tenantId: string) => ({ __label: `tenant:${tenantId}` }),
  tenantToken: async () => "token",
  // Mirrors the real implementation rather than returning a constant: the
  // enforcement switch is meant to depend on the secret, and a hardcoded `true`
  // made the "flag but no secret" test pass for the wrong reason.
  tenantDbAvailable: () => {
    const v = process.env.SUPABASE_JWT_SECRET?.trim();
    return !!v && v.length >= 32;
  },
  clearTenantDbCache: () => {},
}));
vi.mock("@supabase/supabase-js", () => ({
  createClient: () => ({ __label: "service" }),
}));
// A real tenant now passes through the preflight gate. These tests are about
// the CONTEXT, so the gate is held open here; it has its own tests, and the
// closed case is covered in company-not-confined.test.ts.
vi.mock("../tenantpreflight", () => ({
  verifyTenantDb: async () => ({ ok: true, role: "authenticated" }),
  clearPreflightCache: () => {},
}));

const label = (c: unknown) => (c as { __label: string }).__label;

beforeEach(() => {
  process.env.SUPABASE_JWT_SECRET = SECRET;
  process.env.NEXT_PUBLIC_SUPABASE_URL = "https://example.supabase.co";
  process.env.SUPABASE_SERVICE_KEY = "service-key";
  vi.resetModules();
});

describe("db() switches on the context", () => {
  it("returns the service client outside any context", async () => {
    const { db } = await import("../supabase");
    expect(label(db())).toBe("service");
  });

  it("returns a confined client inside one", async () => {
    const { runAsTenant } = await import("../tenantcontext");
    const { db } = await import("../supabase");
    await runAsTenant(A, async () => { expect(label(db())).toBe(`tenant:${A}`); });
  });

  it("serviceDb() stays the service client even inside a context", async () => {
    // This is what keeps the platform tables readable — wa_webhook_dedup and
    // friends have no policy for the confined role and would return zero rows.
    const { runAsTenant } = await import("../tenantcontext");
    const { db, serviceDb } = await import("../supabase");
    await runAsTenant(A, async () => {
      expect(label(db())).toBe(`tenant:${A}`);
      expect(label(serviceDb())).toBe("service");
    });
  });
});

describe("the resolver registration", () => {
  it("works when supabase is imported BEFORE tenantcontext", async () => {
    // The dependency is inverted — tenantcontext registers itself with
    // supabase.ts rather than being imported by it — so which module loads first
    // must not decide whether db() honours the context.
    const { db } = await import("../supabase");
    expect(label(db())).toBe("service");
    const { runAsTenant } = await import("../tenantcontext");
    await runAsTenant(A, async () => { expect(label(db())).toBe(`tenant:${A}`); });
  });
});

describe("the context survives the async shapes this codebase uses", () => {
  it("an awaited promise", async () => {
    const { runAsTenant } = await import("../tenantcontext");
    const { db } = await import("../supabase");
    await runAsTenant(A, async () => {
      await new Promise(r => setTimeout(r, 1));
      expect(label(db())).toBe(`tenant:${A}`);
    });
  });

  it("Promise.all, and nested async functions", async () => {
    const { runAsTenant } = await import("../tenantcontext");
    const { db } = await import("../supabase");
    await runAsTenant(A, async () => {
      await Promise.all([
        (async () => { await new Promise(r => setImmediate(r)); expect(label(db())).toBe(`tenant:${A}`); })(),
        (async () => { await (async () => { expect(label(db())).toBe(`tenant:${A}`); })(); })(),
      ]);
    });
  });

  it("the fire-and-forget void(async…) used for audit logging", async () => {
    // logActivity and several health writes use exactly this shape. If the
    // context did not reach it, audit rows would be written unattributed.
    const { runAsTenant } = await import("../tenantcontext");
    const { db } = await import("../supabase");
    let seen = "";
    await runAsTenant(A, async () => {
      void (async () => { await new Promise(r => setTimeout(r, 2)); seen = label(db()); })();
      await new Promise(r => setTimeout(r, 10));
    });
    expect(seen).toBe(`tenant:${A}`);
  });

  it("a promise created inside but awaited outside", async () => {
    const { runAsTenant } = await import("../tenantcontext");
    const { db } = await import("../supabase");
    let escaped: Promise<string> | null = null;
    await runAsTenant(A, async () => {
      escaped = (async () => { await new Promise(r => setTimeout(r, 2)); return label(db()); })();
    });
    expect(await escaped!).toBe(`tenant:${A}`);
  });
});

describe("the context does not leak", () => {
  it("is gone after the callback returns", async () => {
    const { runAsTenant } = await import("../tenantcontext");
    const { db } = await import("../supabase");
    await runAsTenant(A, async () => { expect(label(db())).toBe(`tenant:${A}`); });
    expect(label(db())).toBe("service");
  });

  it("is gone after the callback throws", async () => {
    // An exception must not strand the context and confine everything after it.
    const { runAsTenant } = await import("../tenantcontext");
    const { db } = await import("../supabase");
    await expect(runAsTenant(A, async () => { throw new Error("boom"); })).rejects.toThrow("boom");
    expect(label(db())).toBe("service");
  });

  it("nests, with the inner tenant winning and the outer restored", async () => {
    const { runAsTenant } = await import("../tenantcontext");
    const { db } = await import("../supabase");
    await runAsTenant(A, async () => {
      await runAsTenant(B, async () => { expect(label(db())).toBe(`tenant:${B}`); });
      expect(label(db())).toBe(`tenant:${A}`);
    });
  });

  it("does not bleed between concurrent contexts", async () => {
    // Two webhooks in flight at once. Interleaved awaits must not swap tenants.
    const { runAsTenant } = await import("../tenantcontext");
    const { db } = await import("../supabase");
    const seen: string[] = [];
    const one = runAsTenant(A, async () => {
      await new Promise(r => setTimeout(r, 5));
      seen.push(label(db()));
    });
    const two = runAsTenant(B, async () => {
      await new Promise(r => setTimeout(r, 1));
      seen.push(label(db()));
    });
    await Promise.all([one, two]);
    expect(seen.sort()).toEqual([`tenant:${A}`, `tenant:${B}`].sort());
  });

  it("runUnscoped drops back to the service client deliberately", async () => {
    const { runAsTenant, runUnscoped } = await import("../tenantcontext");
    const { db } = await import("../supabase");
    await runAsTenant(A, async () => {
      expect(label(runUnscoped(() => db()))).toBe("service");
      expect(label(db())).toBe(`tenant:${A}`);
    });
  });
});

describe("accessors", () => {
  it("report the tenant inside, and null outside", async () => {
    const { runAsTenant, currentTenantId } = await import("../tenantcontext");
    expect(currentTenantId()).toBeNull();
    await runAsTenant(A, async () => { expect(currentTenantId()).toBe(A); });
    expect(currentTenantId()).toBeNull();
  });

  it("refuse an empty tenant rather than opening a claimless context", async () => {
    const { runAsTenant } = await import("../tenantcontext");
    await expect(runAsTenant("", async () => 1)).rejects.toThrow(/requires a tenant/);
  });
});

describe("the enforcement switch", () => {
  // Deploying the wiring must be inert. Two independent things have to be true
  // before a webhook moves onto a confined client, so that neither pasting a
  // secret into Vercel nor merging the wiring changes behaviour on its own.
  it("is off with the secret but no flag", async () => {
    delete process.env.MINDBIRD_TENANT_DB;
    const { enforcementEnabled } = await import("../tenantcontext");
    expect(enforcementEnabled()).toBe(false);
  });

  it("is off with the flag but no secret", async () => {
    delete process.env.SUPABASE_JWT_SECRET;
    process.env.MINDBIRD_TENANT_DB = "on";
    const { enforcementEnabled } = await import("../tenantcontext");
    expect(enforcementEnabled()).toBe(false);
  });

  it("is on only with both", async () => {
    process.env.MINDBIRD_TENANT_DB = "on";
    const { enforcementEnabled } = await import("../tenantcontext");
    expect(enforcementEnabled()).toBe(true);
  });

  it("treats anything other than \"on\" as off", async () => {
    const { enforcementEnabled } = await import("../tenantcontext");
    for (const v of ["", "off", "true", "1", "ON ", "yes"]) {
      process.env.MINDBIRD_TENANT_DB = v;
      // "ON " passes because it is trimmed and lowercased; the rest must not.
      expect(enforcementEnabled(), JSON.stringify(v)).toBe(v.trim().toLowerCase() === "on");
    }
  });

  it("withTenantIfEnabled runs unscoped while the switch is off", async () => {
    delete process.env.MINDBIRD_TENANT_DB;
    const { withTenantIfEnabled } = await import("../tenantcontext");
    const { db } = await import("../supabase");
    expect(label(await withTenantIfEnabled(A, async () => db()))).toBe("service");
  });

  it("withTenantIfEnabled confines once the switch is on", async () => {
    process.env.MINDBIRD_TENANT_DB = "on";
    const { withTenantIfEnabled } = await import("../tenantcontext");
    const { db } = await import("../supabase");
    // B, not A. A is the COMPANY id, and the company is deliberately exempt
    // from confinement after the 2026-09-18 incident — so asserting on A here
    // would be asserting the opposite of the policy. The exemption and the
    // isolation it must not weaken are pinned in company-not-confined.test.ts.
    expect(label(await withTenantIfEnabled(B, async () => db()))).toBe(`tenant:${B}`);
  });

  it("withTenantIfEnabled leaves the COMPANY on the service client", async () => {
    // Stated here too, next to the switch it belongs to, so that reading this
    // block does not leave the impression that "on" confines everybody.
    process.env.MINDBIRD_TENANT_DB = "on";
    const { withTenantIfEnabled } = await import("../tenantcontext");
    const { db } = await import("../supabase");
    expect(label(await withTenantIfEnabled(A, async () => db()))).toBe("service");
  });

  it("runs unscoped for a null tenant even when the switch is on", async () => {
    // A webhook for a number with no channel row and no env match. Better to
    // behave exactly as today than to throw and drop the message.
    process.env.MINDBIRD_TENANT_DB = "on";
    const { withTenantIfEnabled } = await import("../tenantcontext");
    const { db } = await import("../supabase");
    expect(label(await withTenantIfEnabled(null, async () => db()))).toBe("service");
  });
});

// The owner's home workspace is configurable (OWNER_TENANT_ID).
//
// 9 Dec 2026: the owner console moved from Analytix Labs (a customer) to
// MindBird.in (the company that runs Mindbird). The owner is still proven by
// credentials/passkey, never by a database row; OWNER_TENANT_ID only says which
// business the owner works in. Unset or malformed → the company, exactly as
// before, so a missing setting can never strand the owner.
import { describe, it, expect, beforeEach, vi } from "vitest";

vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined }) }));
const dbCalls = vi.hoisted(() => ({ row: null as Record<string, unknown> | null }));
vi.mock("../supabase", () => {
  const q: Record<string, unknown> = {};
  for (const m of ["from", "select", "eq", "insert", "update", "maybeSingle", "single"]) q[m] = () => q;
  q.then = (r: (v: unknown) => void) => r({ data: dbCalls.row, error: null });
  return { db: () => q, serviceDb: () => q };
});

import { createSession, verifySession, liveSessionUser } from "@/lib/auth";
import { verifyTeamLogin, hashPassword } from "@/lib/team";
import { COMPANY_TENANT_ID, ownerTenantId } from "../tenant";

const OWNER = "owner@alabs.local";
const MINDBIRD = "f9952b76-5985-4112-903c-d35531b63253";

beforeEach(() => {
  process.env.ADMIN_JWT_SECRET = "x".repeat(40);
  process.env.ADMIN_USER = OWNER;
  delete process.env.ADMIN_TOKEN_EPOCH;
  delete process.env.OWNER_TENANT_ID;
  dbCalls.row = null;
});

describe("ownerTenantId", () => {
  it("is the company when unset — nothing changes until it is configured", () => {
    expect(ownerTenantId()).toBe(COMPANY_TENANT_ID);
  });
  it("is the configured business", () => {
    process.env.OWNER_TENANT_ID = ` ${MINDBIRD.toUpperCase()} `;
    expect(ownerTenantId()).toBe(MINDBIRD);
  });
  it("ignores a value that is not a business id", () => {
    for (const v of ["", "mindbird", "f9952b76", `${MINDBIRD}x`]) {
      process.env.OWNER_TENANT_ID = v;
      expect(ownerTenantId(), v).toBe(COMPANY_TENANT_ID);
    }
  });
});

describe("the owner's session lands in the configured business", () => {
  const owner = { email: OWNER, name: "Owner", role: "admin" as const, tokenVersion: 0, tenantId: COMPANY_TENANT_ID, owner: true };

  it("a signed-in owner works in MindBird.in once OWNER_TENANT_ID says so", async () => {
    const token = await createSession(owner);
    process.env.OWNER_TENANT_ID = MINDBIRD;
    expect(await verifySession(token)).toMatchObject({ owner: true, tenantId: MINDBIRD });
  });

  it("a passkey / 2FA sign-in lands there too", async () => {
    process.env.OWNER_TENANT_ID = MINDBIRD;
    expect(await liveSessionUser(OWNER, "Owner", true)).toMatchObject({ owner: true, tenantId: MINDBIRD });
  });

  it("the login route builds the owner in the owner's business, not a hard-coded company", async () => {
    const src = (await import("node:fs")).readFileSync(new URL("../../app/api/admin/login/route.ts", import.meta.url), "utf8");
    expect(src).not.toMatch(/tenantId: COMPANY_TENANT_ID, owner: true/);
    expect(src).not.toMatch(/member\.tenantId === COMPANY_TENANT_ID/);
  });
});

describe("the owner's own team row", () => {
  const row = (tenant: string) => ({ id: "o", email: OWNER, active: true, role: "admin", tenant_id: tenant, password_hash: hashPassword("right-pass-1") });

  it("signs in from the owner's business", async () => {
    process.env.OWNER_TENANT_ID = MINDBIRD;
    dbCalls.row = row(MINDBIRD);
    expect(await verifyTeamLogin(OWNER, "right-pass-1")).toMatchObject({ tenantId: MINDBIRD });
  });

  it("is refused anywhere else — the company included, once the owner has moved", async () => {
    process.env.OWNER_TENANT_ID = MINDBIRD;
    dbCalls.row = row(COMPANY_TENANT_ID);
    expect(await verifyTeamLogin(OWNER, "right-pass-1")).toBeNull();
  });
});

describe("the owner's business is protected like the company", () => {
  it("cannot be deleted", async () => {
    process.env.OWNER_TENANT_ID = MINDBIRD;
    const src = (await import("node:fs")).readFileSync(new URL("../tenantdelete.ts", import.meta.url), "utf8");
    expect(src).toMatch(/tenantId === ownerTenantId\(\)/);
  });
  it("cannot be suspended", async () => {
    const src = (await import("node:fs")).readFileSync(new URL("../tenantadmin.ts", import.meta.url), "utf8");
    expect(src).toMatch(/id === ownerTenantId\(\) && \(patch\.status === "suspended"/);
  });
});

describe("Owner → Businesses shows where the owner works", () => {
  const read = (p: string) => (require("node:fs") as typeof import("node:fs")).readFileSync(require("node:path").join(__dirname, "..", "..", p), "utf8");

  it("the list API says which business is the owner's", () => {
    expect(read("app/api/owner/tenants/route.ts")).toMatch(/ownerTenantId: ownerTenantId\(\)/);
  });

  it("tags the owner's business, not Analytix Labs as 'this portal'", () => {
    const page = read("app/admin/owner/tenants/page.tsx");
    expect(page).not.toMatch(/this portal/);
    expect(page).toMatch(/your workspace/);
  });

  it("can view Analytix Labs read-only; only the owner's own business has no View as", () => {
    const page = read("app/admin/owner/tenants/page.tsx");
    expect(page).toMatch(/tenant\.id !== ownerHome && <ViewAsButton/);
    expect(page).not.toMatch(/tenant\.id !== COMPANY && <ViewAsButton/);
  });

  it("protects the owner's business on screen as the server does", () => {
    expect(read("app/admin/owner/tenants/page.tsx")).toMatch(/const isProtected = !!tenant && \(tenant\.id === COMPANY \|\| tenant\.id === ownerHome\)/);
  });
});

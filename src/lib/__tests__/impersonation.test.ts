// "View as tenant" is the most dangerous thing in an owner console: it points
// the platform operator's session at a customer's data. These tests are about
// the three properties that make it safe rather than merely convenient.
//
//   1. the cookie alone grants NOTHING — it works only beside a session that is
//      the platform owner, re-checked against the environment every request
//   2. it cannot be confused with any other token this codebase issues
//   3. it is read-only, enforced rather than requested
import { describe, it, expect, vi, beforeEach } from "vitest";

const SECRET = "k".repeat(48);
const TENANT = "22222222-2222-2222-2222-222222222222";
const OWNER = "owner@example.com";

beforeEach(() => {
  process.env.ADMIN_JWT_SECRET = SECRET;
  vi.resetModules();
});

describe("the cookie itself", () => {
  it("round-trips the tenant and the actor", async () => {
    const { mintImpersonation, readImpersonation } = await import("../impersonation");
    const imp = await readImpersonation(await mintImpersonation(TENANT, OWNER));
    expect(imp?.tenantId).toBe(TENANT);
    expect(imp?.actorEmail).toBe(OWNER);
  });

  it("lowercases the actor so the comparison against a session cannot miss", async () => {
    const { mintImpersonation, readImpersonation } = await import("../impersonation");
    const imp = await readImpersonation(await mintImpersonation(TENANT, "Owner@Example.COM"));
    expect(imp?.actorEmail).toBe(OWNER);
  });

  it("rejects a forged or tampered cookie", async () => {
    const { mintImpersonation, readImpersonation } = await import("../impersonation");
    const good = await mintImpersonation(TENANT, OWNER);
    expect(await readImpersonation(good.slice(0, -3) + "aaa")).toBeNull();
    expect(await readImpersonation("not.a.jwt")).toBeNull();
    expect(await readImpersonation(undefined)).toBeNull();
    expect(await readImpersonation("")).toBeNull();
  });

  it("rejects one signed with a DIFFERENT subsystem's key", async () => {
    // The whole reason for a derived, purpose-separated key. A session cookie
    // or a half-authenticated 2FA ticket must not verify here, and vice versa.
    const { mintImpersonation, readImpersonation } = await import("../impersonation");
    const token = await mintImpersonation(TENANT, OWNER);

    const { createSession } = await import("../auth");
    const session = await createSession({ email: OWNER, name: "O", role: "admin", tenantId: TENANT });
    expect(await readImpersonation(session)).toBeNull();

    const { verifySession } = await import("../auth");
    expect(await verifySession(token)).toBeNull();
  });

  it("expires — it is not a mode you can live in", async () => {
    const { IMPERSONATION_TTL_SECONDS } = await import("../impersonation");
    expect(IMPERSONATION_TTL_SECONDS).toBeLessThanOrEqual(60 * 60);
    expect(IMPERSONATION_TTL_SECONDS).toBeGreaterThanOrEqual(5 * 60);
  });

  it("refuses to mint without both a tenant and an actor", async () => {
    const { mintImpersonation } = await import("../impersonation");
    await expect(mintImpersonation("", OWNER)).rejects.toThrow(/tenant/);
    await expect(mintImpersonation(TENANT, "")).rejects.toThrow(/actor/);
  });

  it("is httpOnly and scoped to the whole site", async () => {
    const { IMPERSONATION_COOKIE_OPTIONS } = await import("../impersonation");
    expect(IMPERSONATION_COOKIE_OPTIONS.httpOnly).toBe(true);
    expect(IMPERSONATION_COOKIE_OPTIONS.sameSite).toBe("lax");
    expect(IMPERSONATION_COOKIE_OPTIONS.path).toBe("/");
  });
});

describe("the key is separated from every other subsystem", () => {
  it("derives a distinct key from ADMIN_JWT_SECRET", async () => {
    const { deriveKey, IMPERSONATION_KEY_INFO, TICKET_KEY_INFO, TOTP_ENC_KEY_INFO, TENANT_SECRET_KEY_INFO } =
      await import("../keys");
    const keys = [
      deriveKey(IMPERSONATION_KEY_INFO),
      deriveKey(TICKET_KEY_INFO),
      deriveKey(TOTP_ENC_KEY_INFO),
      deriveKey(TENANT_SECRET_KEY_INFO),
    ];
    // All different from each other, and none equal to the raw secret.
    expect(new Set(keys.map(k => k.toString("hex"))).size).toBe(keys.length);
    const raw = Buffer.from(SECRET, "utf8");
    for (const k of keys) expect(k.equals(raw)).toBe(false);
  });
});

describe("read-only is enforced in BEHAVIOUR, not just present in the source", () => {
  // Added after a mutation: replacing the guard's condition with `if (false)`
  // — disabling it completely — passed every source-text assertion below,
  // because the strings they look for are all still there. Source checks catch
  // deletion; only running the thing catches disabling it.
  const IMPERSONATING = {
    email: "owner@example.com", name: "O", role: "admin" as const,
    tenantId: TENANT, impersonating: { ofTenantId: TENANT, ownTenantId: "own", startedAt: 1 },
  };
  const NORMAL = { email: "a@b.c", name: "A", role: "admin" as const, tenantId: TENANT };

  async function scopedWith(user: unknown) {
    vi.resetModules();
    vi.doMock("../auth", () => ({ currentUser: async () => user }));
    vi.doMock("../tenantcontext", () => ({ withTenantIfEnabled: async (_t: unknown, fn: () => unknown) => fn() }));
    return (await import("../routescope")).scoped;
  }

  it("refuses a POST with 403 while impersonating, and never runs the handler", async () => {
    const scoped = await scopedWith(IMPERSONATING);
    let ran = false;
    const h = scoped(async (_r: Request) => { ran = true; return new Response("ok"); });
    const res = await h(new Request("https://x.test/api/admin/thing", { method: "POST" }));
    expect((res as Response).status).toBe(403);
    expect(ran).toBe(false);
    expect((await (res as Response).json()).error).toMatch(/Read-only/);
  });

  it.each(["PATCH", "PUT", "DELETE"])("refuses %s too", async (method) => {
    const scoped = await scopedWith(IMPERSONATING);
    const h = scoped(async (_r: Request) => new Response("ok"));
    const res = await h(new Request("https://x.test/api/admin/thing", { method }));
    expect((res as Response).status).toBe(403);
  });

  it("lets a GET through while impersonating — the point is to SEE their data", async () => {
    const scoped = await scopedWith(IMPERSONATING);
    let ran = false;
    const h = scoped(async (_r: Request) => { ran = true; return new Response("ok"); });
    await h(new Request("https://x.test/api/admin/thing", { method: "GET" }));
    expect(ran).toBe(true);
  });

  it("treats a handler with no Request as a read", async () => {
    // GET handlers frequently take no arguments; POST/PATCH/DELETE always need
    // the body or the params. That inference is load-bearing and is pinned here.
    const scoped = await scopedWith(IMPERSONATING);
    let ran = false;
    const h = scoped(async () => { ran = true; return new Response("ok"); });
    await h();
    expect(ran).toBe(true);
  });

  it("does NOT restrict a normal session", async () => {
    const scoped = await scopedWith(NORMAL);
    let ran = false;
    const h = scoped(async (_r: Request) => { ran = true; return new Response("ok"); });
    await h(new Request("https://x.test/api/admin/thing", { method: "POST" }));
    expect(ran).toBe(true);
  });
});

describe("read-only is enforced, not requested", () => {
  // routescope.ts refuses writes for an impersonating session. Checked at the
  // source because the alternative is trusting a banner, and a banner is a
  // request rather than a control.
  const src = () =>
    require("fs").readFileSync(require("path").join(__dirname, "../routescope.ts"), "utf8") as string;

  it("scoped() blocks non-GET while impersonating", () => {
    const s = src();
    expect(s).toMatch(/impersonating/);
    expect(s).toMatch(/method !== "GET"/);
    expect(s).toMatch(/status: 403/);
  });

  it("allows the safe methods through", () => {
    const s = src();
    for (const m of ["GET", "HEAD", "OPTIONS"]) expect(s).toContain(`"${m}"`);
  });

  it("refuses with a 403, not a thrown error", () => {
    // A throw becomes an opaque 500 and the reason never reaches the screen, so
    // a deliberate policy refusal would read as a crash.
    expect(src()).not.toMatch(/Promise\.reject[\s\S]{0,120}Read-only/);
  });
});

describe("the banner cannot be omitted from a screen", () => {
  it("is mounted in the admin layout, not in one page", () => {
    const { readFileSync, existsSync } = require("fs");
    const { join } = require("path");
    const layout = join(__dirname, "../../app/admin/layout.tsx");
    expect(existsSync(layout)).toBe(true);
    expect(readFileSync(layout, "utf8")).toMatch(/ImpersonationBanner/);
  });
});

// ── The overlay decision, which is where the real gate lives ─────────────────
//
// Added after a mutation test: removing the owner check — the single condition
// that stops a stolen cookie working for anybody — left every test above
// GREEN. They exercise the token in isolation and the enforcement by reading
// source text, and neither touches the decision itself. These do, which is
// also why the decision was pulled out of currentUser() into a pure function.
describe("who the overlay actually applies to", () => {
  const OWN = "00000000-0000-0000-0000-000000000001";
  const owner = { email: OWNER, tenantId: OWN };
  const imp = (actor = OWNER, tid = TENANT) => ({ tenantId: tid, actorEmail: actor, startedAt: 1_700_000_000_000 });

  it("applies for the platform owner", async () => {
    const { applyImpersonation } = await import("../impersonation");
    const u = applyImpersonation(owner, imp(), true);
    expect(u.tenantId).toBe(TENANT);
    expect(u.impersonating).toEqual({ ofTenantId: TENANT, ownTenantId: OWN, startedAt: 1_700_000_000_000 });
  });

  it("does NOT apply to a non-owner holding a perfectly valid cookie", () => {
    // The property that makes a stolen impersonation cookie worthless. The
    // cookie is genuine and unexpired; the session simply is not the owner's,
    // and that is decided from the environment, not from the cookie.
    return import("../impersonation").then(({ applyImpersonation }) => {
      const notOwner = { email: "someone@tenant.example", tenantId: OWN };
      const u = applyImpersonation(notOwner, imp("someone@tenant.example"), false);
      expect(u.tenantId).toBe(OWN);
      expect(u.impersonating).toBeUndefined();
    });
  });

  it("does NOT apply when the cookie names a different person than the session", async () => {
    const { applyImpersonation } = await import("../impersonation");
    const u = applyImpersonation(owner, imp("other-owner@example.com"), true);
    expect(u.tenantId).toBe(OWN);
    expect(u.impersonating).toBeUndefined();
  });

  it("is a no-op for the owner's own tenant", async () => {
    const { applyImpersonation } = await import("../impersonation");
    const u = applyImpersonation(owner, imp(OWNER, OWN), true);
    expect(u.tenantId).toBe(OWN);
    expect(u.impersonating).toBeUndefined();
  });

  it("passes the session straight through when there is no cookie", async () => {
    const { applyImpersonation } = await import("../impersonation");
    expect(applyImpersonation(owner, null, true)).toBe(owner);
  });

  it("matches the actor case-insensitively, as the cookie is lowercased", async () => {
    const { applyImpersonation } = await import("../impersonation");
    const u = applyImpersonation({ email: "Owner@Example.com", tenantId: OWN }, imp(), true);
    expect(u.tenantId).toBe(TENANT);
  });
});

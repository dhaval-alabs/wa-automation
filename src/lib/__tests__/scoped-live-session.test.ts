// An admin route needs a LIVE session, not just a signed cookie.
//
// Middleware checks the signature and expiry. Around twenty routes trusted that
// alone, so a deactivated member's cookie kept working on them for up to seven
// days — and because no user meant no tenant, they ran on the service client
// and read every workspace. scoped() now stops them.
import { describe, it, expect, vi, beforeEach } from "vitest";

const h = vi.hoisted(() => ({ user: null as null | { tenantId: string; impersonating?: unknown } }));
vi.mock("../auth", () => ({ currentUser: async () => h.user }));
vi.mock("../tenantcontext", () => ({ withTenantIfEnabled: async (_t: unknown, fn: () => unknown) => fn() }));
vi.mock("../apikeys", () => ({ resolveApiKey: async () => null }));
vi.mock("../ratelimit", () => ({ rateLimit: async () => ({ allowed: true }), apiPerKey: {} }));

const { scoped } = await import("../routescope");
const { SESSIONLESS_AUTH_PATHS } = await import("../sessionless");

const handler = vi.fn(async (_req: Request) => new Response("ran"));
const call = (path: string) => scoped(handler)(new Request(`https://portal.test${path}`));

beforeEach(() => { h.user = null; handler.mockClear(); });

describe("scoped() and a session that no longer verifies", () => {
  it("refuses a signed-in admin route before the handler runs", async () => {
    for (const p of ["/api/admin/kb", "/api/admin/form-responses", "/api/admin/kb/concepts/export", "/api/admin/ai/agents"]) {
      expect((await call(p)).status, p).toBe(401);
    }
    expect(handler).not.toHaveBeenCalled();
  });

  it("still lets every sign-in step through — they are how a session is made", async () => {
    for (const p of SESSIONLESS_AUTH_PATHS) expect(await (await call(p)).text(), p).toBe("ran");
  });

  it("still lets logout clear a dead cookie — otherwise nobody could sign out or back in", async () => {
    expect(await (await call("/api/admin/logout")).text()).toBe("ran");
  });

  it("runs normally for a live user", async () => {
    h.user = { tenantId: "t1" };
    expect(await (await call("/api/admin/kb")).text()).toBe("ran");
  });

  it("leaves routes outside /api/admin to their own gate", async () => {
    expect(await (await call("/api/webhooks/whatsapp")).text()).toBe("ran");
  });
});

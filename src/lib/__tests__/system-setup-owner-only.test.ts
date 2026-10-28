// System setup is the platform owner's, not every business's.
//
// /admin/setup shows how Mindbird itself is run: its migrations (with their
// SQL), its environment variable names, its Supabase project link. It was
// gated on the admin role, which every customer's own admin holds, and the
// checklist behind it (/api/admin/system/status) had no role check at all —
// so any business on the platform could read Mindbird's configuration.
import { describe, it, expect, vi, beforeEach } from "vitest";
import { readFileSync } from "fs";
import { join } from "path";

const h = vi.hoisted(() => ({ owner: false, lsqCalls: 0 }));

vi.mock("../auth", () => ({ isPlatformOwner: async () => h.owner, requireRoleAdmin: async () => true }));
vi.mock("../routescope", () => ({ scoped: <T,>(handler: T) => handler }));
vi.mock("../store", () => ({
  countContacts: async () => 12,
  listDocuments: async () => [{ status: "ready" }],
  listConversations: async () => [{ status: "escalated" }, { status: "open" }],
}));
vi.mock("../leadsquared", () => ({ lsqHealthCheck: async () => { h.lsqCalls++; return { ok: false, detail: "Not configured — set LSQ_ACCESS_KEY" }; } }));
vi.mock("../router", () => ({ routerEnabled: () => true }));
vi.mock("../router/faq", () => ({ faqCount: () => 3 }));
vi.mock("../ads", () => ({ getAdsAccountId: async () => null, getAdsPageId: async () => null, getAdAccount: async () => ({ ok: false }) }));
vi.mock("../supabase", () => ({ db: () => ({ from: () => ({ select: () => ({ limit: async () => ({ error: null }) }) }) }) }));
vi.mock("next/navigation", () => ({ redirect: (to: string) => { throw new Error(`redirect:${to}`); } }));

const status = await import("../../app/api/admin/system/status/route");
const setup = await import("../../app/api/admin/system/setup/route");
const { default: SetupLayout } = await import("../../app/admin/setup/layout");

beforeEach(() => { h.owner = false; h.lsqCalls = 0; });

describe("a business admin", () => {
  it("still gets everything the Home tab reads: the counts and the router", async () => {
    // Leaving `router` out crashed /admin for every non-owner on 28 Oct.
    const body = await (await status.GET()).json();
    expect(body).toEqual({
      counts: { contacts: 12, kbDocuments: 1, conversations: 2, needsAttention: 1 },
      router: { enabled: true, faqEntries: 3 },
    });
  });

  it("never gets the platform checklist, its env-variable names, or its CRM probe", async () => {
    const text = JSON.stringify(await (await status.GET()).json());
    expect(text).not.toMatch(/GEMINI|META_WA|SUPABASE|LSQ_|steps/);
    expect(h.lsqCalls).toBe(0);
  });

  it("is refused the setup diagnostics", async () => {
    const res = await setup.GET();
    expect(res.status).toBe(403);
    expect(JSON.stringify(await res.json())).not.toMatch(/migrations|supabase\.com/);
  });

  it("is sent back to the portal from /admin/setup", async () => {
    await expect(SetupLayout({ children: null })).rejects.toThrow("redirect:/admin");
  });
});

describe("the platform owner", () => {
  it("gets the checklist with the counts", async () => {
    h.owner = true;
    const body = await (await status.GET()).json();
    expect(body.counts.contacts).toBe(12);
    expect(Object.keys(body.steps)).toEqual(["database", "ai", "knowledge", "whatsapp", "webhook", "crm"]);
  });

  it("gets the setup diagnostics and the page", async () => {
    h.owner = true;
    const res = await setup.GET();
    expect(res.status).toBe(200);
    expect(await res.json()).toHaveProperty("migrations");
    await expect(SetupLayout({ children: "page" })).resolves.toBe("page");
  });
});

describe("the sidebar", () => {
  it("shows System setup to the owner only", () => {
    const src = readFileSync(join(process.cwd(), "src/app/admin/page.tsx"), "utf8");
    expect(src).toMatch(/\{isOwner && \(\s*<a href="\/admin\/setup"/);
    expect(src).not.toMatch(/\{isAdmin && \(\s*<a href="\/admin\/setup"/);
  });
});

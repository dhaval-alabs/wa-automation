// The ops team manages templates (19 Dec 2026): create, edit, copy, delete —
// on its own numbers and the shared ones (api / no team, e.g. the primary).
// Admins on every number. Nobody else changes templates, and ops never changes
// another team's (sales').
import { describe, it, expect, vi, beforeEach } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const h = vi.hoisted(() => ({ user: null as unknown, channels: {} as Record<string, { team: string | null }> }));
vi.mock("../auth", () => ({ currentUser: async () => h.user }));
vi.mock("../channels", () => ({ getChannel: async (id: string) => h.channels[id] ?? null }));
vi.mock("../supabase", () => ({ db: () => ({}) }));
vi.mock("../tenantfilter", () => ({ ownRows: (q: unknown) => q }));

const { canManageTemplates, canManageTemplatesOn } = await import("../teams");
const { templateManager, templateNumberRefusal } = await import("../templateaccess");
const { canOpenTab } = await import("../portal-tabs");

const admin = { role: "admin", team: null };
const ops = { role: "member", team: "ops" as const };
const opsLead = { role: "lead", team: "ops" as const };
const sales = { role: "member", team: "sales" as const };

beforeEach(() => { h.user = null; h.channels = { opsNo: { team: "ops" }, salesNo: { team: "sales" }, apiNo: { team: "api" }, plain: { team: null } }; });

describe("the rule", () => {
  it("admins manage templates everywhere, including the main number", () => {
    expect(canManageTemplates(admin)).toBe(true);
    expect(canManageTemplatesOn(admin, null)).toBe(true);
    expect(canManageTemplatesOn(admin, { team: "sales" })).toBe(true);
  });
  it("ops members and leads manage templates on ops numbers and the shared ones, never sales'", () => {
    for (const u of [ops, opsLead]) {
      expect(canManageTemplates(u)).toBe(true);
      expect(canManageTemplatesOn(u, { team: "ops" })).toBe(true);
      expect(canManageTemplatesOn(u, { team: "api" })).toBe(true);   // e.g. Organic · primary
      expect(canManageTemplatesOn(u, { team: null })).toBe(true);    // unassigned = everyone's
      expect(canManageTemplatesOn(u, { team: "sales" })).toBe(false);
      expect(canManageTemplatesOn(u, { team: "marketing" })).toBe(false);
      expect(canManageTemplatesOn(u, null)).toBe(false);             // no number picked
    }
  });
  it("no other team, and no unassigned member, manages templates", () => {
    for (const u of [sales, { role: "member", team: "marketing" as const }, { role: "member", team: null }, { role: "lead", team: "sales" as const }]) {
      expect(canManageTemplates(u)).toBe(false);
      expect(canManageTemplatesOn(u, { team: u.team })).toBe(false);
    }
  });
  it("ops can open the Templates screen", () => {
    expect(canOpenTab(ops, "templates")).toBe(true);
    expect(canOpenTab(sales, "templates")).toBe(false);
  });
});

describe("enforced on the server", () => {
  it("only admins and template teams get past the first check", async () => {
    h.user = sales; expect(await templateManager()).toBeNull();
    h.user = null; expect(await templateManager()).toBeNull();
    h.user = ops; expect(await templateManager()).toBe(ops);
  });
  it("the number's team is looked up here, never taken from the request", async () => {
    expect(await templateNumberRefusal(ops as never, "opsNo")).toBeNull();
    expect(await templateNumberRefusal(ops as never, "apiNo")).toBeNull();
    expect(await templateNumberRefusal(ops as never, "plain")).toBeNull();
    expect(await templateNumberRefusal(ops as never, "salesNo")).toMatch(/another team/);
    expect(await templateNumberRefusal(ops as never, null)).toMatch(/Pick the number/);
    expect(await templateNumberRefusal(ops as never, "unknown")).toMatch(/not connected/);
    expect(await templateNumberRefusal(admin as never, null)).toBeNull();
  });

  const read = (p: string) => readFileSync(join(process.cwd(), p), "utf8");
  const handler = (src: string, m: string) => { const a = src.indexOf(`export const ${m} `); const b = src.indexOf("\nexport const ", a + 1); return src.slice(a, b < 0 ? undefined : b); };
  it("create, edit, delete and header upload check the person first and the number before acting", () => {
    const t = read("src/app/api/admin/templates/route.ts");
    for (const m of ["POST", "PATCH", "DELETE"]) {
      const body = handler(t, m);
      expect(body.indexOf("await templateManager()"), m).toBeGreaterThan(-1);
      expect(body.indexOf("await templateManager()"), m).toBeLessThan(body.indexOf("req.json()"));
      expect(body.indexOf("templateNumberRefusal(manager, body.channelId)"), m).toBeGreaterThan(body.indexOf("req.json()"));
      expect(body.indexOf("templateNumberRefusal("), m).toBeLessThan(body.search(/createTemplate\(|editTemplate\(|deleteTemplate\(|credsFor\(/));
    }
    const media = handler(read("src/app/api/admin/templates/media/route.ts"), "POST");
    expect(media.indexOf("await templateManager()")).toBeLessThan(media.indexOf("req.formData()"));
    expect(media.indexOf("templateNumberRefusal(manager, channelId)")).toBeLessThan(media.indexOf("uploadSampleMedia("));
  });
  it("the bulk copy tool (Settings) stays admin-only", () => {
    const c = read("src/app/api/admin/templates/copy/route.ts");
    for (const m of ["GET", "POST"]) expect(handler(c, m)).toContain("await requireRoleAdmin()");
  });
});

describe("the screen", () => {
  const page = readFileSync(join(process.cwd(), "src/app/admin/page.tsx"), "utf8");
  const tab = page.slice(page.indexOf("function TemplatesTab("), page.indexOf("function TemplateViewer("));
  it("decides the buttons from the same rule, per number shown", () => {
    expect(page).toContain('{tab === "templates" && <TemplatesTab me={me} />}');
    expect(tab).toContain("const canWrite = canManageTemplatesOn(me, channelRows0.find(c => c.id === channelId) ?? null);");
    expect(tab).not.toMatch(/\bisAdmin\b/);
    expect(tab).toMatch(/\{canWrite && \(\s*<button onClick=\{openNewBuilder\}/);
    const writeBlock = tab.slice(tab.indexOf("{canWrite && (<>"), tab.indexOf("</>)}"));
    for (const label of ["Copy to another number", "Make a copy to change", 'title="Delete"']) expect(writeBlock).toContain(label);
  });
  it("opens on the team's own number for ops", () => {
    expect(tab).toContain("c.team === me.team");
  });
});

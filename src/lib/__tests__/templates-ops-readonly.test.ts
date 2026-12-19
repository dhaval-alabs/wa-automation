// The ops team can open Templates (19 Dec 2026) to read and use them; only an
// admin can create, change, copy or delete one. The screen hides those actions
// for everyone else, and the API refuses them regardless.
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { canOpenTab } from "../portal-tabs";

const read = (p: string) => readFileSync(join(process.cwd(), p), "utf8");
const page = read("src/app/admin/page.tsx");
const tab = page.slice(page.indexOf("function TemplatesTab("), page.indexOf("function TemplateViewer("));

describe("Templates for the ops team", () => {
  it("ops members and leads can open it", () => {
    expect(canOpenTab({ role: "member", team: "ops" }, "templates")).toBe(true);
    expect(canOpenTab({ role: "lead", team: "ops" }, "templates")).toBe(true);
  });

  it("the screen is told whether this person is an admin", () => {
    expect(page).toContain('{tab === "templates" && <TemplatesTab isAdmin={isAdmin} />}');
  });

  it("New template, Edit, Copy to another number, Make a copy and Delete are admin-only on screen", () => {
    expect(tab).toMatch(/\{isAdmin && \(\s*<button onClick=\{openNewBuilder\}/);
    expect(tab).toContain("{isAdmin && t.id && EDITABLE_TPL_STATUSES.includes(t.status) && (");
    const adminBlock = tab.slice(tab.indexOf("{isAdmin && (<>"), tab.indexOf("</>)}"));
    for (const label of ["Copy to another number", "Make a copy to change", 'title="Delete"']) expect(adminBlock).toContain(label);
    expect(tab).toContain("onCopy={isAdmin ? () =>");
    expect(tab).toContain("onEdit={isAdmin && EDITABLE_TPL_STATUSES.includes(viewing.status)");
  });

  it("every template write is refused to non-admins by the API", () => {
    const routes: [string, string[]][] = [
      ["src/app/api/admin/templates/route.ts", ["POST", "PATCH", "DELETE"]],
      ["src/app/api/admin/templates/copy/route.ts", ["GET", "POST"]],
      ["src/app/api/admin/templates/media/route.ts", ["POST"]],
    ];
    for (const [file, methods] of routes) {
      const src = read(file);
      for (const m of methods) {
        const start = src.indexOf(`export const ${m} `);
        expect(start, `${file} ${m}`).toBeGreaterThan(-1);
        const next = src.indexOf("\nexport const ", start + 1);
        const body = src.slice(start, next < 0 ? undefined : next);
        expect(body, `${file} ${m}`).toContain("await requireRoleAdmin()");
      }
    }
  });
});

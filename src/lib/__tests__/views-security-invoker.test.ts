// Every view over tenant data must set security_invoker = true.
//
// This is the one place where RLS is bypassed by DEFAULT rather than by
// mistake. Since PostgreSQL 15 a view carries a `security_invoker` option that
// defaults to FALSE, meaning the view reads its base tables as the view's OWNER
// instead of as the caller — and the owner owns the tables, so the caller's RLS
// policies are never consulted.
//
// Reproduced on PostgreSQL 16 before 0086 was written: a two-tenant table
// returned 1 row queried directly and 2 rows through a view over it. The leak is
// total and completely silent, and the same client reading the base table
// behaves correctly, which is what makes it hard to notice.
//
// So a view added later is a leak unless somebody remembers a Postgres default.
// This test is that memory.
import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync } from "fs";
import { join } from "path";

const ROOT = join(__dirname, "../../..");
const MIGRATIONS = join(ROOT, "supabase/migrations");

function allSql(): { file: string; sql: string }[] {
  return readdirSync(MIGRATIONS)
    .filter(f => f.endsWith(".sql"))
    .map(f => ({ file: f, sql: readFileSync(join(MIGRATIONS, f), "utf8") }));
}

// Views the schema creates, with the migration that created each.
function declaredViews(): Map<string, string> {
  const out = new Map<string, string>();
  for (const { file, sql } of allSql()) {
    for (const m of sql.matchAll(/create\s+(?:or\s+replace\s+)?view\s+([a-z_][a-z0-9_]*)/gi)) {
      out.set(m[1].toLowerCase(), file);
    }
  }
  return out;
}

// Views somewhere given security_invoker = true.
function invokerViews(): Set<string> {
  const names = new Set<string>();
  for (const { sql } of allSql()) {
    // Either set explicitly on the view…
    for (const m of sql.matchAll(/alter\s+view\s+([a-z_][a-z0-9_]*)\s+set\s*\(\s*security_invoker\s*=\s*true/gi)) {
      names.add(m[1].toLowerCase());
    }
    // …or declared inline at creation.
    for (const m of sql.matchAll(/create\s+(?:or\s+replace\s+)?view\s+([a-z_][a-z0-9_]*)\s+with\s*\([^)]*security_invoker\s*=\s*true/gi)) {
      names.add(m[1].toLowerCase());
    }
    // …or set by a loop over a literal list, as 0086 does.
    if (/security_invoker\s*=\s*true/i.test(sql) && /foreach\s+\w+\s+in\s+array/i.test(sql)) {
      for (const m of sql.matchAll(/'([a-z_][a-z0-9_]*)'/gi)) names.add(m[1].toLowerCase());
    }
  }
  return names;
}

describe("views over tenant data", () => {
  const views = declaredViews();

  it("there are views to check — the control", () => {
    expect(views.size).toBeGreaterThan(0);
  });

  it("all set security_invoker = true", () => {
    const withInvoker = invokerViews();
    const leaky = [...views.entries()]
      .filter(([name]) => !withInvoker.has(name))
      .map(([name, file]) => `${name} (created in ${file})`)
      .sort();

    expect(leaky, [
      "These views do not set security_invoker = true:",
      ...leaky.map(v => `  - ${v}`),
      "",
      "PostgreSQL defaults it to FALSE, so the view reads its base tables as the",
      "view OWNER and the caller's RLS is never applied. A tenant-confined client",
      "would see EVERY tenant's rows through it while the same client reading the",
      "base table correctly saw only its own.",
      "",
      "Add: alter view <name> set (security_invoker = true);",
    ].join("\n")).toEqual([]);
  });
});

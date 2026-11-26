// Every table with a tenant_id must be behind row-level security.
//
// kb_concepts was added in 0105 with a tenant_id column, an index on it, and
// no policy. The column alone enforces nothing: 0085 had put every other
// tenant-scoped table behind RLS, and a table created afterwards simply missed
// the list. A portal request authenticated as one tenant could then read and
// write another's concepts — the hole 0085 exists to close, reopened by a new
// table.
//
// routescope.ts confines each handler to its tenant in application code, and
// that is the belt. This is the braces, and the braces are what hold when
// somebody adds a route and forgets the wrapper.
//
// Asserted against the migration files rather than a live database, so it runs
// in CI and fails on the commit that adds the table, not months later.
import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync } from "fs";
import { join } from "path";

const DIR = join(__dirname, "../../../supabase/migrations");
const files = readdirSync(DIR).filter(f => f.endsWith(".sql")).sort();

/** Table names inside a `foreach t in array array[...]` block. */
function namesInArrays(text: string): string[] {
  const out: string[] = [];
  for (const block of text.matchAll(/array\s*\[([\s\S]*?)\]/gi)) {
    for (const n of block[1].matchAll(/'([a-z_][a-z0-9_]*)'/g)) out.push(n[1]);
  }
  return out;
}

/**
 * Tables that carry a tenant_id.
 *
 * Read per FILE, not from the whole corpus joined together: 0083 adds the
 * column to a list of tables and 0085 enables RLS on a different list, both
 * written as array literals. Parsing every array in one pass would treat
 * "was given the column" as "was given a policy" and the suite would pass
 * while the hole it exists to find was open.
 */
function tenantTables(): string[] {
  const out = new Set<string>();
  for (const f of files) {
    const text = readFileSync(join(DIR, f), "utf8");
    for (const m of text.matchAll(/create table\s+(?:if not exists\s+)?([a-z_][a-z0-9_]*)/gi)) {
      const body = text.slice(m.index ?? 0, (m.index ?? 0) + 4000).split(/;\s*$/m)[0];
      if (/\btenant_id\b/.test(body)) out.add(m[1]);
    }
    for (const m of text.matchAll(/alter table\s+([a-z_]+)\s+add column if not exists tenant_id/gi)) out.add(m[1]);
    // A migration whose job is adding the column to a list of tables.
    if (/add column if not exists tenant_id/i.test(text)) for (const n of namesInArrays(text)) out.add(n);
  }
  return [...out].sort();
}

/**
 * Every table any migration creates, with or without a tenant_id.
 *
 * Tenant tables are not the only ones the public API roles must not reach:
 * wa_user_2fa (TOTP secrets), wa_rate_limits (the limiter's own counters) and
 * wa_addons had no tenant_id, so the check above never looked at them, and all
 * three sat with RLS off until 0132.
 */
function allTables(): string[] {
  const out = new Set<string>();
  for (const f of files) {
    const text = readFileSync(join(DIR, f), "utf8");
    for (const m of text.matchAll(/create table\s+(?:if not exists\s+)?(?:public\.)?([a-z_][a-z0-9_]*)/gi)) out.add(m[1]);
  }
  return [...out].sort();
}

/** Tables some migration puts behind row-level security. */
function rlsCovered(): Set<string> {
  const out = new Set<string>();
  for (const f of files) {
    const text = readFileSync(join(DIR, f), "utf8");
    if (!/enable row level security/i.test(text)) continue;
    for (const m of text.matchAll(/alter table\s+(?:if exists\s+)?(?:public\.)?([a-z_][a-z0-9_]*)\s+enable row level security/gi)) out.add(m[1]);
    for (const n of namesInArrays(text)) out.add(n);
  }
  return out;
}

describe("tenant isolation covers every tenant table", () => {
  const tables = tenantTables();
  const covered = rlsCovered();

  it("found the tables to check", () => {
    // A parser that silently matches nothing would make this suite pass for
    // the wrong reason, which is worse than no suite.
    expect(tables.length).toBeGreaterThan(20);
    expect(tables).toContain("kb_concepts");
  });

  it("leaves no tenant table without row-level security", () => {
    const missing = tables.filter(t => !covered.has(t));
    expect(missing, `tenant tables with no RLS: ${missing.join(", ")}`).toEqual([]);
  });

  it("covers the knowledge base specifically", () => {
    // These three hold the same knowledge in three forms; protecting two of
    // them is protecting none.
    for (const t of ["kb_documents", "kb_chunks", "kb_concepts"]) {
      expect(covered.has(t), `${t} has no RLS`).toBe(true);
    }
  });
});

describe("row-level security covers every table, tenant_id or not", () => {
  const tables = allTables();
  const covered = rlsCovered();

  it("found the tables to check", () => {
    expect(tables.length).toBeGreaterThan(60);
    for (const t of ["wa_user_2fa", "wa_rate_limits", "wa_addons"]) expect(tables).toContain(t);
  });

  it("leaves no table without row-level security", () => {
    const missing = tables.filter(t => !covered.has(t));
    expect(missing, `tables with no RLS: ${missing.join(", ")}`).toEqual([]);
  });

  it("covers the three tables that had none before 0132", () => {
    for (const t of ["wa_user_2fa", "wa_rate_limits", "wa_addons"]) {
      expect(covered.has(t), `${t} has no RLS`).toBe(true);
    }
  });
});

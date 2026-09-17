import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync } from "fs";
import { join } from "path";
import { COMPANY_TENANT_ID } from "../tenant";

// Mindbird's isolation rests on one claim: every table holding a customer's
// data says which customer it belongs to. Migration 0083 made that true for the
// 59 tables that existed when it was written.
//
// The risk is not that 0083 is wrong — it was tested against a real database.
// The risk is the 60th table. Someone adds a feature six months from now, writes
// a migration, and never thinks about tenancy because nothing forces them to.
// That table then holds one company's data with no way to tell whose it is, and
// nothing fails until two tenants are live and one of them sees the other's
// rows.
//
// So this test holds the schema against 0083's list, and fails on any table that
// belongs to neither. Adding a table means making a decision — tenant-scoped, or
// platform-level and listed below with a reason. It cannot be skipped by
// accident.

const ROOT = join(__dirname, "../../..");
const MIGRATIONS = join(ROOT, "supabase/migrations");
const TENANCY_MIGRATION = "0083_tenants.sql";

// Tables that deliberately have no tenant_id. Each needs a reason, because
// "platform-level" is exactly the excuse someone would reach for to make this
// test go green.
const PLATFORM_TABLES: Record<string, string> = {
  tenants: "the tenant registry itself",
  wa_webhook_dedup: "dedup on Meta's globally-unique message id, not per business",
  wa_login_attempts: "brute-force throttling, keyed on a global email/IP",
  wa_user_2fa: "a person's own credentials; email is the global identity",
  wa_user_passkeys: "a person's own credentials; email is the global identity",
  wa_user_recovery: "a person's own credentials; email is the global identity",
};

function allMigrationSql(): string {
  return readdirSync(MIGRATIONS)
    .filter(f => f.endsWith(".sql"))
    .map(f => readFileSync(join(MIGRATIONS, f), "utf8"))
    .join("\n");
}

// Tables the schema creates. Views are excluded: they carry no rows of their
// own and inherit whatever their base tables say.
function declaredTables(): Set<string> {
  const sql = allMigrationSql();
  const names = [...sql.matchAll(/create\s+table\s+(?:if\s+not\s+exists\s+)?([a-z_][a-z0-9_]*)/gi)]
    .map(m => m[1].toLowerCase());
  return new Set(names);
}

// The tables 0083 actually loops over.
function scopedByMigration(): Set<string> {
  const sql = readFileSync(join(MIGRATIONS, TENANCY_MIGRATION), "utf8");
  const block = sql.match(/foreach\s+t\s+in\s+array\s+array\[([\s\S]*?)\]\s*loop/i);
  if (!block) throw new Error(`table list not found in ${TENANCY_MIGRATION}`);
  return new Set([...block[1].matchAll(/'([a-z_][a-z0-9_]*)'/gi)].map(m => m[1].toLowerCase()));
}

describe("tenant coverage", () => {
  it("every table is either tenant-scoped or explicitly platform-level", () => {
    const scoped = scopedByMigration();
    const unaccounted = [...declaredTables()]
      .filter(t => !scoped.has(t) && !(t in PLATFORM_TABLES))
      .sort();

    expect(unaccounted, [
      `These tables have no tenant_id and are not listed as platform-level:`,
      ...unaccounted.map(t => `  - ${t}`),
      ``,
      `Add each to the array in ${TENANCY_MIGRATION} (with a migration that`,
      `gives it the column), or to PLATFORM_TABLES here with the reason it`,
      `holds no single business's data.`,
    ].join("\n")).toEqual([]);
  });

  it("no table is claimed by both lists", () => {
    const both = [...scopedByMigration()].filter(t => t in PLATFORM_TABLES).sort();
    expect(both, `claimed as both tenant-scoped and platform-level: ${both.join(", ")}`).toEqual([]);
  });

  it("every table the migration scopes actually exists in the schema", () => {
    const declared = declaredTables();
    const phantom = [...scopedByMigration()].filter(t => !declared.has(t)).sort();
    // A name in the list that no migration creates is either a typo or a table
    // that was dropped — both mean the loop silently skips it at runtime, and
    // the skip is reported as a NOTICE nobody reads.
    expect(phantom, `scoped by ${TENANCY_MIGRATION} but never created: ${phantom.join(", ")}`).toEqual([]);
  });

  it("the application constant matches the id the migration defaults to", () => {
    const sql = readFileSync(join(MIGRATIONS, TENANCY_MIGRATION), "utf8");
    // Three places have to agree: the seeded row, the column defaults, and
    // src/lib/tenant.ts. If they drift, rows land under a tenant that does not
    // exist, and the foreign key reports it as a bug in whatever wrote last.
    expect(sql).toContain(`values ('${COMPANY_TENANT_ID}', 'Analytix Labs'`);
    expect(sql).toContain(`company constant uuid := '${COMPANY_TENANT_ID}'`);
  });
});

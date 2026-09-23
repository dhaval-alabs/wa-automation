// Deleting a campaign must not delete the record of what was sent.
//
// wa_send_log and wa_links were created with `references wa_campaigns(id) on
// delete cascade`, so removing one campaign row took with it every record of
// who was messaged, when, whether it was delivered, whether it failed and why
// — and every click. For a messaging business that is the proof of what was
// sent: the answer to a Meta quality review, to a recipient who says they
// never consented, and to a customer disputing a per-message invoice. It
// cannot be reconstructed from anywhere else.
//
// Nothing in the application deletes a campaign, which is why this survived
// unnoticed — and is exactly why it is worth a guard. The person who adds a
// delete button will be thinking about the campaign list, not about three
// years of delivery receipts, and the schema will not warn them. 0099 changed
// both to SET NULL; this stops the next history table from arriving with a
// CASCADE nobody questioned.
//
// Written as a sibling to unique-keys-tenant-scoped.test.ts, and for the same
// reason: the bug is invisible in review, behaves identically until the day it
// matters, and is unrecoverable when it does.
import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync } from "fs";
import { join } from "path";

const MIGRATIONS = join(__dirname, "../../../supabase/migrations");
const files = () =>
  readdirSync(MIGRATIONS).filter(f => f.endsWith(".sql")).sort()
    .map(f => ({ file: f, sql: readFileSync(join(MIGRATIONS, f), "utf8").toLowerCase() }));

// May a table lose its rows when its campaign is deleted? Only if those rows
// are WORK, not RECORD. Each entry states which, because the distinction is
// the whole test and is not obvious from a table name.
const MAY_CASCADE: Record<string, string> = {
  wa_send_queue: "pending recipients. A queue for a campaign that no longer exists would try to send.",
  wa_scheduled_sends: "the same, on a timer. Deleting the campaign is how you cancel them.",
};

// Declared with a cascade and converted afterwards. Listed rather than
// silently tolerated, so the conversion has to keep existing.
const CONVERTED: Record<string, string> = {
  wa_send_log: "0099 — delivery evidence",
  wa_links: "0099 — click history",
};

/** Tables whose CREATE TABLE declares a cascading FK to wa_campaigns. */
function declaredCascades(): Map<string, string> {
  const found = new Map<string, string>();
  for (const { file, sql } of files()) {
    // Split on create-table so each chunk belongs to exactly one table.
    for (const chunk of sql.split(/create table (?:if not exists )?/).slice(1)) {
      const name = chunk.match(/^([a-z][a-z0-9_]*)/)?.[1];
      if (!name) continue;
      const body = chunk.slice(0, chunk.indexOf(");") + 1);
      if (/references\s+wa_campaigns\s*\(\s*id\s*\)\s*on delete cascade/.test(body)) {
        if (!found.has(name)) found.set(name, file);
      }
    }
  }
  return found;
}

describe("campaign deletion", () => {
  it("found the cascades — the control", () => {
    // A regex that matches nothing would pass every assertion below.
    expect(declaredCascades().size).toBeGreaterThanOrEqual(4);
  });

  it("only pending WORK cascades; every RECORD is converted", () => {
    const offenders: string[] = [];
    for (const [table, file] of declaredCascades()) {
      if (table in MAY_CASCADE) continue;
      if (table in CONVERTED) continue;
      offenders.push(`${table} (declared in ${file})`);
    }
    expect(
      offenders,
      `These cascade-delete from wa_campaigns and are neither listed as pending work nor converted:\n` +
      `  ${offenders.join("\n  ")}\n` +
      `If the rows are work in progress, add the table to MAY_CASCADE with the reason.\n` +
      `If they are a record of something that happened, add a migration changing the\n` +
      `foreign key to ON DELETE SET NULL and list it in CONVERTED.`,
    ).toEqual([]);
  });

  it("the conversions actually exist in a migration", () => {
    // Listing a table in CONVERTED must not be a way to silence the test.
    const all = files();
    for (const table of Object.keys(CONVERTED)) {
      const converts = all.some(({ sql }) =>
        sql.includes("on delete set null") &&
        sql.includes(`'${table}'`) &&
        sql.includes("wa_campaigns"));
      expect(converts, `${table} is listed as converted but no migration changes its foreign key`).toBe(true);
    }
  });

  it("0099 finds the constraint in the catalogue rather than guessing its name", () => {
    // `drop constraint if exists <guessed name>` is the version of this that
    // fails open: the drop matches nothing, the add succeeds under the new
    // name, and the table ends up with BOTH — the original cascade still
    // armed, and the migration reporting success.
    const sql = readFileSync(join(MIGRATIONS, "0099_hot_path_indexes.sql"), "utf8").toLowerCase();
    expect(sql).toMatch(/pg_constraint/);
    expect(sql).not.toMatch(/drop constraint if exists wa_send_log_campaign_id_fkey/);
  });
});

describe("the hot-path indexes", () => {
  // 0083 added tenant_id to fifty tables and indexed none of them. These three
  // are the ones whose second column is selective TODAY — the date ranges in
  // dailySentCount and the analytics chart, and the phone lookup behind every
  // contact profile, all of which were sequential scans of the fastest-growing
  // table in the schema.
  it("ships the indexes the hot queries need", () => {
    const sql = readFileSync(join(MIGRATIONS, "0099_hot_path_indexes.sql"), "utf8").toLowerCase();
    for (const idx of [
      "on wa_send_log (tenant_id, sent_at desc)",
      "on wa_send_log (tenant_id, phone, sent_at desc)",
      "on wa_conv_messages (tenant_id, created_at desc)",
    ]) {
      expect(sql, idx).toContain(idx);
    }
  });

  it("leads every one with tenant_id", () => {
    // RLS adds `tenant_id = current_tenant()` to every query and the function
    // is STABLE, so the planner folds it to a constant and can use it as a
    // prefix. An index that does not lead with it stops being usable the day
    // the predicate starts discriminating.
    const sql = readFileSync(join(MIGRATIONS, "0099_hot_path_indexes.sql"), "utf8").toLowerCase();
    for (const m of sql.matchAll(/create index[^;]*?\bon\s+\w+\s*\(([^)]*)\)/g)) {
      expect(m[1].trim(), `index on (${m[1]}) does not lead with tenant_id`).toMatch(/^tenant_id\b/);
    }
  });
});

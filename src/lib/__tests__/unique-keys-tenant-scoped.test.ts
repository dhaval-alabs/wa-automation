// A unique key on a tenant table must be unique WITHIN a tenant.
//
// RLS decides what a tenant can read. It says nothing about uniqueness, and
// every natural key in this schema was written when there was one business, so
// every one of them was global. The consequences are not subtle:
//
//   contacts (phone)   — the first tenant to save a phone number owns that
//                        person platform-wide. The second tenant's upsert
//                        conflicts with a row RLS will not show them, so they
//                        get a duplicate-key error on a number that, as far as
//                        they can tell, is not in the database.
//   wa_settings (key)  — a PRIMARY KEY on `key` alone, so the whole platform
//                        shares ONE row for `ai_enabled`. One tenant turning
//                        the bot off turns it off for everybody.
//   wa_optouts (phone) — wrong in both directions: consent granted to one
//                        business would suppress another's sending, and a
//                        business could not record an opt-out for someone
//                        another had already suppressed.
//
// 0087 and 0088 fixed the keys that existed. This test is about the ones that
// do not exist yet: a migration adding `unique (phone)` or `unique (name)` to a
// new tenant table would be correct-looking, would pass every other test, and
// would reintroduce the same class of bug — invisibly, because with one tenant
// a global key and a per-tenant key behave identically.
//
// So every unique key on a tenant table must fall into one of three buckets,
// and a new one that falls into none of them fails here until somebody decides
// which it is.
import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync } from "fs";
import { join } from "path";

const MIGRATIONS = join(__dirname, "../../../supabase/migrations");
const files = () =>
  readdirSync(MIGRATIONS).filter(f => f.endsWith(".sql")).sort()
    .map(f => ({ file: f, sql: readFileSync(join(MIGRATIONS, f), "utf8").toLowerCase() }));

// The tenant-scoped tables, read from 0083 rather than restated, so this test
// tracks that list instead of drifting from it.
function tenantTables(): Set<string> {
  const sql = readFileSync(join(MIGRATIONS, "0083_tenants.sql"), "utf8").toLowerCase();
  const block = sql.slice(sql.indexOf("array["), sql.indexOf("]", sql.indexOf("array[")));
  return new Set([...block.matchAll(/'([a-z][a-z0-9_]*)'/g)].map(m => m[1]));
}

interface Key { table: string; cols: string; file: string }

// Unique keys and primary keys declared anywhere in the migrations.
function declaredKeys(): Key[] {
  const out: Key[] = [];
  const push = (table: string, cols: string, file: string) =>
    out.push({ table, cols: cols.split(",").map(c => c.trim()).join(", "), file });

  for (const { file, sql } of files()) {
    for (const m of sql.matchAll(/create\s+unique\s+index\s+(?:if\s+not\s+exists\s+)?\S+\s+on\s+([a-z_][a-z0-9_]*)\s*(?:using\s+\w+\s*)?\(([^)]*)\)/g))
      push(m[1], m[2], file);
    for (const m of sql.matchAll(/alter\s+table\s+(?:if\s+exists\s+)?([a-z_][a-z0-9_]*)\s+add\s+constraint\s+\S+\s+unique\s*\(([^)]*)\)/g))
      push(m[1], m[2], file);

    for (const m of sql.matchAll(/create\s+table\s+(?:if\s+not\s+exists\s+)?([a-z_][a-z0-9_]*)\s*\(([\s\S]*?)\n\)\s*;/g)) {
      const [table, body] = [m[1], m[2]];
      for (const u of body.matchAll(/(?<!\w)unique\s*\(([^)]*)\)/g)) push(table, u[1], file);
      for (const u of body.matchAll(/primary\s+key\s*\(([^)]*)\)/g)) push(table, u[1], file);
      for (const line of body.split("\n")) {
        const l = line.trim().replace(/,$/, "");
        const col = l.match(/^([a-z_][a-z0-9_]*)\s+(?:text|uuid|bigint|integer|int|varchar\S*|serial|bigserial|citext)\b/);
        if (col && /\b(unique|primary\s+key)\b/.test(l)) push(table, col[1], file);
      }
    }
  }
  return out;
}

// Keys 0087 rewrote, read out of 0087's own value lists so the two cannot drift.
function rewrittenBy0087(): Set<string> {
  const sql = readFileSync(join(MIGRATIONS, "0087_tenant_scoped_unique_keys.sql"), "utf8").toLowerCase();
  const out = new Set<string>();
  // ('contacts', array['phone']) and ('wa_settings', 'key')
  for (const m of sql.matchAll(/\('([a-z_][a-z0-9_]*)',\s*array\[([^\]]*)\]\)/g))
    out.add(`${m[1]}(${[...m[2].matchAll(/'([a-z_][a-z0-9_]*)'/g)].map(x => x[1]).join(", ")})`);
  for (const m of sql.matchAll(/\('([a-z_][a-z0-9_]*)',\s*'([a-z_][a-z0-9_]*)'\)/g))
    out.add(`${m[1]}(${m[2]})`);
  // Expression indexes, named rather than listed.
  out.add("wa_semantic_cache(normalized_question)");
  out.add("wa_conversations(lower(handle)");
  out.add("wa_batches(lower(name)");
  return out;
}

// Keys that are correct as global keys. The reason is required, because the
// question "should this carry a tenant?" has a real answer each time and the
// answer is what a reviewer needs.
const GLOBAL_BY_DESIGN: Record<string, string> = {
  // Meta's identifiers — already unique across all of Meta. Scoping them would
  // let two tenants each claim the same WhatsApp number, or store one inbound
  // message twice.
  "wa_channels(phone_number_id)": "Meta's phone number id",
  "wa_channels(ig_user_id)": "Meta's Instagram account id",
  "wa_channels(page_id)": "Meta's Facebook Page id (messenger rows only, 0133)",
  "wa_conv_messages(meta_message_id)": "Meta's message id — the dedup key",
  "wa_fb_comment_log(comment_id)": "Meta's comment id",
  "wa_ig_comment_log(comment_id)": "Meta's comment id",
  "wa_form_links(source_form_id, waba_id)": "Meta's form and WABA ids",
  "wa_ad_campaign_map(ad_id)": "Meta's ad id",
  "wa_portal_campaigns(campaign_id)": "Meta's campaign id",

  // Login resolves a member by email before any tenant is known, so the lookup
  // runs unscoped and ends in maybeSingle(). Two rows there means no data, and
  // getMemberAuthState returning nothing logs the member out — so scoping this
  // would silently lock out both tenants that shared an email address.
  "wa_users(email)": "login resolves identity before a tenant exists",

  // Codes that appear in public URLs. These MUST be globally unique or the URL
  // is ambiguous — site_key is how an anonymous widget request is resolved to a
  // tenant, so a duplicate would route a visitor to the wrong business. Global
  // uniqueness is the security property, not a limitation.
  "wa_channels(site_key)": "public widget key — resolves an anonymous request to a tenant",
  "wa_links(code)": "public short link",
  "wa_handle_sources(ref_code)": "public referral code",
  "wa_handle_sources(short_slug)": "public short link — resolves an anonymous request to a tenant",
  "wa_session_refs(ref_code)": "public session code",
  "wa_growth_tools(slug)": "public landing-page slug",

  // Transitively scoped: the leading column is a tenant-owned uuid, so two
  // tenants can never reach the same key. Adding tenant_id would be inert.
  "wa_send_queue(campaign_id, phone)": "campaign_id is a tenant-owned uuid",
  "wa_sequence_enrollments(sequence_id, phone)": "sequence_id is a tenant-owned uuid",
  "wa_sequence_steps(sequence_id, step_index)": "sequence_id is a tenant-owned uuid",
  "wa_batch_members(batch_id, contact_id)": "batch_id is a tenant-owned uuid",
  "wa_flow_sessions(conversation_id)": "conversation_id is a tenant-owned uuid",
};

describe("unique keys on tenant tables", () => {
  const tables = tenantTables();
  const keys = declaredKeys().filter(k => tables.has(k.table));

  it("the inventory found the tables and the keys — the control", () => {
    // Without this, a broken regex would empty the list and pass everything.
    expect(tables.size).toBe(59);
    expect(keys.length).toBeGreaterThan(50);
  });

  it("every key is tenant-scoped, rewritten by 0087, or global by design", () => {
    const rewritten = rewrittenBy0087();
    const unclassified = [...new Set(
      keys
        .filter(k => !/\btenant_id\b/.test(k.cols))          // already scoped
        .filter(k => k.cols !== "id")                         // surrogate uuid
        .filter(k => !rewritten.has(`${k.table}(${k.cols})`))
        .filter(k => !(`${k.table}(${k.cols})` in GLOBAL_BY_DESIGN))
        .map(k => `${k.table}(${k.cols})   [${k.file}]`),
    )].sort();

    expect(unclassified, [
      "These unique keys on tenant tables are global and unclassified:",
      ...unclassified.map(k => `  - ${k}`),
      "",
      "With one tenant a global key and a per-tenant key behave identically, so",
      "this will not show up in any other test. With two, whichever tenant gets",
      "there first owns the value platform-wide and the other receives a",
      "duplicate-key error naming a row RLS will not let them see.",
      "",
      "Decide which it is:",
      "  • tenant-local value (a phone, an email, a name, a setting key)",
      "    → declare the key as (tenant_id, …), or add it to 0087/0088",
      "  • an external id, a public URL code, or a key already led by a",
      "    tenant-owned uuid",
      "    → add it to GLOBAL_BY_DESIGN in this test WITH the reason",
    ].join("\n")).toEqual([]);
  });

  it("0087 and 0088 cover the same keys", () => {
    // A table in one but not the other means either its global key is never
    // dropped, or 0088 refuses because the replacement was never created.
    const read = (f: string) => readFileSync(join(MIGRATIONS, f), "utf8").toLowerCase();
    // 0088's part C pairs two INDEX NAMES, which look just like a
    // (table, column) spec to this regex. Index names are dropped by suffix.
    const specs = (sql: string) =>
      new Set([
        ...[...sql.matchAll(/\('([a-z_][a-z0-9_]*)',\s*array\[([^\]]*)\]\)/g)]
          .map(m => `${m[1]}(${[...m[2].matchAll(/'([a-z_]+)'/g)].map(x => x[1]).join(",")})`),
        ...[...sql.matchAll(/\('([a-z_][a-z0-9_]*)',\s*'([a-z_][a-z0-9_]*)'\)/g)]
          .filter(m => !m[1].endsWith("_idx") && !m[2].endsWith("_idx"))
          .map(m => `${m[1]}(${m[2]})`),
      ]);

    const a = specs(read("0087_tenant_scoped_unique_keys.sql"));
    const b = specs(read("0088_drop_global_unique_keys.sql"));
    expect([...a].filter(x => !b.has(x)).sort(), "in 0087 but never dropped by 0088").toEqual([]);
    expect([...b].filter(x => !a.has(x)).sort(), "0088 drops a key 0087 never replaced").toEqual([]);
  });

  it("no exemption is stale", () => {
    const present = new Set(keys.map(k => `${k.table}(${k.cols})`));
    const stale = Object.keys(GLOBAL_BY_DESIGN).filter(k => !present.has(k)).sort();
    expect(stale, `GLOBAL_BY_DESIGN excuses keys that no longer exist: ${stale.join(", ")}`).toEqual([]);
  });
});

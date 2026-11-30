// Taking your data with you.
//
// The other half of offboarding. A customer who leaves could not previously be
// deleted (0096 fixed that) and still could not take a copy of their own
// contacts and conversations — which is the right they exercise far more often
// than deletion, and the one a prospective customer asks about before signing.
//
// ── An allowlist, not "everything with a tenant_id" ─────────────────────────
//
// The purge in 0096 deliberately walks information_schema, because missing a
// table there means leaving data behind forever. An export must do the exact
// opposite and name what it includes, because the same "every table with a
// tenant_id" sweep would hand the customer:
//
//   wa_channels.token      a live Meta access token that can send as them
//   tenant_secrets         their CRM credentials, encrypted with OUR key
//   tenant_api_keys        the hashes their integrations authenticate against
//
// A file that gets emailed around and sits in a downloads folder is the last
// place any of those belong. So the rule is inverted here on purpose: a new
// table is absent from the export until somebody decides it belongs, which
// fails towards "incomplete" rather than towards "leaked".
//
// The asymmetry is the point, and it is why these two live in different files
// rather than sharing a table list.

import { serviceDb } from "./supabase";

export interface ExportTable {
  /** The table as the database names it. */
  table: string;
  /** What it is, for somebody reading the file who has never seen the schema. */
  describes: string;
  /** Columns to omit. Everything else comes through. */
  omit?: string[];
}

// What a departing customer gets. Ordered roughly as a person would read it:
// who they talked to, what was said, then the machinery around it.
export const EXPORTED: ExportTable[] = [
  { table: "contacts", describes: "People, with their attributes and tags" },
  { table: "wa_contact_records", describes: "Full records from your other systems (for example sign-ups), kept with each person" },
  { table: "wa_conversations", describes: "Every conversation thread" },
  { table: "wa_conv_messages", describes: "Every message, inbound and outbound" },
  { table: "wa_optouts", describes: "Who asked not to be messaged, and when" },
  { table: "wa_campaigns", describes: "Broadcast campaigns and their results" },
  { table: "wa_send_log", describes: "What was sent, to whom, and what Meta said" },
  { table: "wa_quick_replies", describes: "Saved replies" },
  { table: "kb_documents", describes: "Knowledge base documents the AI answered from" },
  // Channels carry live Meta credentials. The customer needs to know WHICH
  // numbers were theirs; they do not need — and must not be handed — the token
  // that sends as them.
  { table: "wa_channels", describes: "Connected numbers and channels", omit: ["token", "app_secret"] },
];

// Named so the omission is a decision on the record rather than an oversight
// somebody has to infer from absence.
export const DELIBERATELY_EXCLUDED: Record<string, string> = {
  tenant_secrets: "CRM and AI credentials. Encrypted with Mindbird's key, so the customer could not read them anyway — and a file is the wrong place for them.",
  tenant_api_keys: "Only hashes are stored; the keys themselves were shown once at creation and are not recoverable.",
  wa_users: "Login identities, including password hashes and two-factor secrets.",
  kb_chunks: "Embedding vectors derived from kb_documents, which ARE exported. Megabytes of floats nobody can use.",
  wa_webhook_dedup: "Meta message ids kept to drop duplicates. Platform plumbing, not customer data.",
};

export interface TenantExport {
  tenantId: string;
  exportedAt: string;
  /** table -> rows */
  data: Record<string, unknown[]>;
  /** What is in the file and what each table means. */
  manifest: { table: string; describes: string; rows: number; omitted?: string[] }[];
  /** What is deliberately absent, and why. */
  excluded: Record<string, string>;
  /** Tables that could not be read — named rather than silently missing. */
  errors: { table: string; error: string }[];
}

/**
 * Everything a tenant may take with them.
 *
 * serviceDb, and deliberately so: this runs for the OWNER acting on a tenant's
 * behalf, outside that tenant's context, and a confined client would read
 * nothing. The tenant id is applied as an explicit filter on every table
 * instead — which is also what makes a missing filter a visible bug here
 * rather than something RLS quietly covers up.
 *
 * A table that fails is recorded in `errors` and the rest still export. A
 * partial file that says what is missing is far more useful to somebody
 * leaving than no file at all.
 */
export async function exportTenant(tenantId: string): Promise<TenantExport> {
  const out: TenantExport = {
    tenantId,
    exportedAt: new Date().toISOString(),
    data: {},
    manifest: [],
    excluded: DELIBERATELY_EXCLUDED,
    errors: [],
  };

  for (const spec of EXPORTED) {
    try {
      // Paged: PostgREST returns at most 1,000 rows per request, so a single
      // select silently cut every table at 1,000 — a business with more
      // messages than that got a partial history with no error.
      const all: Record<string, unknown>[] = [];
      let failed: string | null = null;
      for (let from = 0; ; from += 1000) {
        const { data, error } = await serviceDb()
          .from(spec.table)
          .select("*")
          .eq("tenant_id", tenantId)
          .range(from, from + 999);
        if (error) { failed = error.message; break; }
        all.push(...(((data as Record<string, unknown>[]) ?? [])));
        if (!data || data.length < 1000) break;
      }
      if (failed) {
        out.errors.push({ table: spec.table, error: failed });
        continue;
      }
      const rows = all.map(r => {
        if (!spec.omit?.length) return r;
        const copy = { ...r };
        for (const k of spec.omit) delete copy[k];
        return copy;
      });
      out.data[spec.table] = rows;
      out.manifest.push({
        table: spec.table,
        describes: spec.describes,
        rows: rows.length,
        ...(spec.omit?.length ? { omitted: spec.omit } : {}),
      });
    } catch (e) {
      out.errors.push({ table: spec.table, error: e instanceof Error ? e.message : String(e) });
    }
  }

  // Messages moved out of the database by the archive (messagearchive.ts) are
  // still this business's history and belong in the file.
  try {
    const { allArchivedMessages } = await import("./messagearchive");
    const { rows, unreadable } = await allArchivedMessages(tenantId);
    if (rows.length || unreadable) {
      out.data[ARCHIVED_MESSAGES] = rows;
      out.manifest.push({ table: ARCHIVED_MESSAGES, describes: "Older messages kept in the archive (same fields as wa_conv_messages)", rows: rows.length });
    }
    if (unreadable) out.errors.push({ table: ARCHIVED_MESSAGES, error: `${unreadable} archive file(s) could not be read` });
  } catch (e) {
    out.errors.push({ table: ARCHIVED_MESSAGES, error: e instanceof Error ? e.message : String(e) });
  }
  return out;
}

/** Where archived messages appear in the export file. */
export const ARCHIVED_MESSAGES = "wa_conv_messages_archived";

// Erasing one person, on their business's instruction.
//
// ── Why ──────────────────────────────────────────────────────────────────────
//
// India's DPDP Act (s.12) gives every person the right to have their data
// erased, and a business that uses Mindbird answers that right through us: it
// is the Data Fiduciary, we are its Data Processor, and s.8(7) makes it "cause
// its Data Processor to erase". Until 16 Dec 2026 the only tools were an
// opt-out (stops messages, keeps everything) and closing the whole business
// (tenantdelete.ts). Nothing removed one person, while /legal/data-deletion
// promised exactly that.
//
// ── What it removes ──────────────────────────────────────────────────────────
//
// Everything this business holds that is tied to the person: their contact,
// every conversation on their number (WhatsApp, and Instagram / Messenger /
// web chats that captured it as lead_phone), the messages, notes, ownership
// trail, archived message files, the files THEY sent, send records, queued
// sends, consent records, journeys, forms, carts and orders, tracked links,
// CRM pushes not yet made, and attribution. ERASE_STEPS is the list, and
// person-erase.test.ts fails when a migration adds a table with a person's
// key that is neither erased here nor named in NOT_ERASED with a reason.
//
// What it does NOT touch, and the screen says so: copies already in tools the
// business connected (LeadSquared, Sheets, Slack...) and Meta's own copies.
//
// ── Order, so a failure never strands data with no way back to it ───────────
//
//   1. find the conversations and contacts. A failed lookup stops here,
//      before anything is deleted.
//   2. remove the files the person sent, and the archived message files.
//      If any removal fails, STOP: the rows still point at what is left, so
//      running the erase again finds it. Deleting rows first would leave
//      files nobody can find again.
//   3. delete the rows, table by table. Each is idempotent, so a table that
//      failed is retried by simply running the erase again.
//   4. the conversations and contacts themselves, last.
//
// Business files (brochures, images the business uploaded) are never removed:
// only files stored from the chat (source 'chat') that no other conversation
// links to. A brochure the person forwarded back is the business's file.
//
// Every query runs on a client confined to the business (scopeToBusiness), so
// a phone number that exists in two businesses is erased only in the one that
// asked.

import { serviceDb } from "./supabase";
import { scopeToBusiness } from "./scopedclient";
import { backendFor, supabaseBackend, removeBackupCopies, bucketPathOf, r2PathOf, type BackendName } from "./mediastore";
import { archivedMessages, deleteConversationArchive } from "./messagearchive";
import { encodeKey } from "./objectstore";

type Key = "conversation" | "phone" | "last10" | "contact";

export interface EraseStep { table: string; column: string; key: Key }

/**
 * Every table holding a person's data, and the key it is erased by.
 * Children before parents; wa_conversations and contacts come last.
 */
export const ERASE_STEPS: readonly EraseStep[] = [
  // Hanging off a conversation.
  { table: "wa_conv_messages", column: "conversation_id", key: "conversation" },
  // Team notes are not named here: they go with their conversation (on delete
  // cascade), and conversation-notes.test.ts keeps that table to the notes store.
  { table: "wa_conversation_owner_history", column: "conversation_id", key: "conversation" },
  { table: "wa_flow_sessions", column: "conversation_id", key: "conversation" },
  { table: "wa_grounding_audits", column: "conversation_id", key: "conversation" },
  { table: "wa_router_events", column: "conversation_id", key: "conversation" },
  { table: "wa_message_archive", column: "conversation_id", key: "conversation" },
  { table: "wa_carts", column: "conversation_id", key: "conversation" },
  { table: "wa_form_responses", column: "conversation_id", key: "conversation" },
  { table: "wa_sequence_enrollments", column: "conversation_id", key: "conversation" },
  // Keyed by the number (or the Instagram / Messenger id) itself.
  { table: "wa_router_events", column: "phone", key: "phone" },
  { table: "wa_carts", column: "phone", key: "phone" },
  { table: "wa_orders", column: "phone", key: "phone" },
  { table: "wa_form_responses", column: "phone", key: "phone" },
  { table: "wa_sequence_enrollments", column: "phone", key: "phone" },
  { table: "wa_send_log", column: "phone", key: "phone" },
  { table: "wa_send_queue", column: "phone", key: "phone" },
  { table: "wa_scheduled_sends", column: "phone", key: "phone" },
  { table: "wa_rule_sends", column: "phone", key: "phone" },
  { table: "wa_consent_log", column: "phone", key: "phone" },
  { table: "wa_contact_records", column: "phone", key: "phone" },
  { table: "wa_crm_session", column: "phone", key: "phone" },
  { table: "wa_crm_sync", column: "payload->>phone", key: "phone" },
  { table: "wa_flow_arms", column: "phone", key: "phone" },
  { table: "wa_links", column: "phone", key: "phone" },
  { table: "wa_otp_codes", column: "phone", key: "phone" },
  { table: "wa_session_refs", column: "matched_wa_id", key: "phone" },
  { table: "wa_ig_follow_gates", column: "igsid", key: "phone" },
  { table: "wa_contact_events", column: "phone10", key: "last10" },
  { table: "wa_crm_lookups", column: "phone10", key: "last10" },
  { table: "wa_crm_stage_seen", column: "phone10", key: "last10" },
  // Keyed by the contact row.
  { table: "wa_batch_members", column: "contact_id", key: "contact" },
  { table: "wa_consent_log", column: "contact_id", key: "contact" },
  { table: "wa_scheduled_sends", column: "contact_id", key: "contact" },
  { table: "wa_contact_records", column: "contact_id", key: "contact" },
  // The person themselves, last.
  { table: "wa_conversations", column: "id", key: "conversation" },
  { table: "contacts", column: "id", key: "contact" },
];

/**
 * Tables that carry a person-shaped column but are deliberately not erased,
 * with the reason. person-erase.test.ts reads this alongside ERASE_STEPS.
 */
export const NOT_ERASED: Readonly<Record<string, string>> = {
  wa_optouts: "the do-not-contact list: kept by default so the person is never messaged again (the admin can choose to remove it too)",
  wa_activity_log: "the team's audit trail; the Rules require access logs to be kept for a year",
  tenant_audit: "the platform's audit trail of what staff did",
  wa_integration_events: "holds only the last 4 digits, which identify nobody",
  wa_email_log: "emails to the business's own staff, not to its customers",
  wa_semantic_cache: "shared answers to common questions, with no link to who asked",
  wa_user_recovery: "a staff member's own recovery number, not a customer's",
  wa_feedback: "staff feedback about Mindbird, not customer data",
};

export interface EraseReport {
  conversations: number;
  contacts: number;
  messages: number;
  files: number;
  archiveFiles: number;
  /** Rows removed per table, for the audit entry. */
  removed: Record<string, number>;
  /** Tables (or steps) that failed; running the erase again retries them. */
  failed: string[];
  keptOnDoNotContact: boolean;
  /** True when step 2 failed and no rows were touched. */
  stoppedBeforeRows: boolean;
}

interface FileRow { sha256: string; path: string; backend: BackendName; source: string | null }

type Db = ReturnType<typeof serviceDb>;

export interface EraseDeps {
  /** A client confined to the business. */
  db: Db;
  /** Delete one stored file everywhere it lives. Throws on failure. */
  removeFile(row: FileRow): Promise<void>;
  /** Archived messages of a conversation (to find the files they link). */
  readArchive(conversationId: string): Promise<Record<string, unknown>[]>;
  /** Delete archive objects. Throws on failure. */
  deleteArchive(keys: string[]): Promise<number>;
  /** The storage path in a media link, or null when it is not one of ours. */
  pathOf(url: string): string | null;
}

/** The forms a number is stored in across the tables, and its last ten digits. */
export function phoneVariants(raw: string): { exact: string[]; last10: string } | null {
  const d = String(raw ?? "").replace(/\D/g, "");
  if (d.length < 8) return null;
  const set = new Set([d]);
  if (d.length === 10) set.add(`91${d}`);
  if (d.length === 12 && d.startsWith("91")) set.add(d.slice(2));
  for (const v of [...set]) set.add(`+${v}`);
  return { exact: [...set], last10: d.slice(-10) };
}

const CHUNK = 200;
const chunks = <T,>(xs: T[]): T[][] => {
  const out: T[][] = [];
  for (let i = 0; i < xs.length; i += CHUNK) out.push(xs.slice(i, i + CHUNK));
  return out;
};

async function selectIn<T>(db: Db, table: string, cols: string, column: string, values: string[]): Promise<T[]> {
  const out: T[] = [];
  for (const part of chunks(values)) {
    const { data, error } = await db.from(table).select(cols).in(column, part);
    if (error) throw new Error(`${table}: ${error.message}`);
    out.push(...((data ?? []) as T[]));
  }
  return out;
}

/** Delete one stored file everywhere it lives (its store, the old Supabase copy, backups). Throws on failure. */
export async function removeStoredFile(row: { backend: BackendName; path: string }): Promise<void> {
  const backend = backendFor(row.backend);
  if (!backend) throw new Error(`file storage "${row.backend}" is not configured`);
  await backend.remove([row.path]);
  // A file moved to R2 keeps its Supabase copy until every old link is re-pointed.
  if (row.backend === "r2") await supabaseBackend.remove([row.path]);
  await removeBackupCopies([row.path]);
}

function defaultDeps(tenantId: string): EraseDeps {
  return {
    db: scopeToBusiness(serviceDb(), tenantId),
    removeFile: removeStoredFile,
    readArchive: (conversationId) => archivedMessages(conversationId, 1_000_000, { tenantId }),
    deleteArchive: (keys) => deleteConversationArchive(tenantId, keys),
    pathOf: (url) => bucketPathOf(url) ?? r2PathOf(url),
  };
}

/**
 * Erase one person from one business.
 *
 * `phone` is the number (or the Instagram / Messenger id) the person is known
 * by. Throws, having deleted nothing, when the person cannot be looked up.
 * Otherwise returns a report; `failed` lists what to retry.
 */
export async function erasePerson(
  input: { tenantId: string; phone: string; keepDoNotContact: boolean },
  deps: EraseDeps = defaultDeps(input.tenantId),
): Promise<EraseReport> {
  if (!input.tenantId) throw new Error("No business to erase from.");
  const v = phoneVariants(input.phone);
  if (!v) throw new Error("That is not a number we can look up.");
  const { db } = deps;

  // 1. Who is this? Any failure here stops before a single delete.
  const byPhone = await selectIn<{ id: string; phone: string | null }>(db, "wa_conversations", "id, phone", "phone", v.exact);
  const byLead = await selectIn<{ id: string; phone: string | null }>(db, "wa_conversations", "id, phone", "lead_phone", v.exact);
  const convs = new Map<string, string | null>();
  for (const c of [...byPhone, ...byLead]) convs.set(c.id, c.phone);
  const convIds = [...convs.keys()];
  // The Instagram / Messenger id of a linked chat is that chat's "phone".
  const phones = [...new Set([...v.exact, ...[...convs.values()].filter((p): p is string => !!p)])];
  const contacts = await selectIn<{ id: string }>(db, "contacts", "id", "phone", v.exact);
  const contactIds = contacts.map(c => c.id);

  const report: EraseReport = {
    conversations: convIds.length, contacts: contactIds.length, messages: 0, files: 0, archiveFiles: 0,
    removed: {}, failed: [], keptOnDoNotContact: input.keepDoNotContact, stoppedBeforeRows: false,
  };

  // 2. Files, before the rows that lead to them.
  const live = convIds.length ? await selectIn<{ media_url: string | null }>(db, "wa_conv_messages", "media_url", "conversation_id", convIds) : [];
  const archive = convIds.length ? await selectIn<{ object_key: string }>(db, "wa_message_archive", "object_key", "conversation_id", convIds) : [];
  const archivedUrls: string[] = [];
  for (const id of convIds) {
    if (!archive.length) break;
    for (const m of await deps.readArchive(id)) if (typeof m.media_url === "string") archivedUrls.push(m.media_url);
  }
  const paths = new Set<string>();
  for (const url of [...live.map(m => m.media_url), ...archivedUrls]) {
    const p = url ? deps.pathOf(url) : null;
    if (p) paths.add(p);
  }
  const files = paths.size ? await selectIn<FileRow>(db, "wa_media_files", "sha256, path, backend, source", "path", [...paths]) : [];
  const own = new Set(convIds);
  for (const f of files) {
    if (f.source !== "chat") continue;             // the business's own upload
    // A link may carry the path as stored (Supabase) or percent-encoded (R2).
    let shared = false, lookupFailed = false;
    for (const pattern of new Set([`%/${f.path}`, `%/${encodeKey(f.path)}`])) {
      const { data, error } = await db.from("wa_conv_messages").select("conversation_id").like("media_url", pattern).limit(500);
      if (error) { report.failed.push(`files (${error.message})`); lookupFailed = true; break; }
      if ((data ?? []).some(r => !own.has((r as { conversation_id: string }).conversation_id))) { shared = true; break; }
    }
    if (lookupFailed || shared) continue;   // unknown, or someone else's chat links it too
    try {
      await deps.removeFile(f);
      const del = await db.from("wa_media_files").delete().eq("sha256", f.sha256);
      if (del.error) throw new Error(del.error.message);
      report.files++;
    } catch (e) {
      report.failed.push(`file ${f.path.split("/").pop()} (${e instanceof Error ? e.message : String(e)})`);
    }
  }
  if (archive.length) {
    try { report.archiveFiles = await deps.deleteArchive(archive.map(a => a.object_key)); }
    catch (e) { report.failed.push(`archived messages (${e instanceof Error ? e.message : String(e)})`); }
  }
  if (report.failed.length) {
    report.stoppedBeforeRows = true;
    return report;
  }

  // 3 + 4. The rows.
  const valuesFor = (key: Key): string[] =>
    key === "conversation" ? convIds : key === "contact" ? contactIds : key === "last10" ? [v.last10] : phones;
  const steps = [...ERASE_STEPS];
  if (!input.keepDoNotContact) steps.splice(steps.length - 2, 0, { table: "wa_optouts", column: "phone", key: "last10" });
  for (const s of steps) {
    const values = valuesFor(s.key);
    if (!values.length) continue;
    let n = 0;
    try {
      for (const part of chunks(values)) {
        const { error, count } = await db.from(s.table).delete({ count: "exact" }).in(s.column, part);
        if (error) throw new Error(error.message);
        n += count ?? 0;
      }
    } catch (e) {
      report.failed.push(`${s.table} (${e instanceof Error ? e.message : String(e)})`);
      continue;
    }
    if (n) report.removed[s.table] = (report.removed[s.table] ?? 0) + n;
  }
  report.messages = report.removed.wa_conv_messages ?? 0;

  if (input.keepDoNotContact) {
    const { error } = await db.from("wa_optouts").upsert({ phone: v.last10, reason: "erased on request" }, { onConflict: "tenant_id,phone" });
    if (error) report.failed.push(`do-not-contact list (${error.message})`);
  }
  return report;
}

/** One line for the audit trail: counts only, the number cut to its last four digits. */
export function eraseSummary(phone: string, r: EraseReport): string {
  const tail = String(phone).replace(/\D/g, "").slice(-4);
  const parts = [
    `${r.conversations} chat${r.conversations === 1 ? "" : "s"}`,
    `${r.messages} message${r.messages === 1 ? "" : "s"}`,
    `${r.files + r.archiveFiles} file${r.files + r.archiveFiles === 1 ? "" : "s"}`,
  ];
  const kept = r.keptOnDoNotContact ? "; number kept on the do-not-contact list" : "";
  const failed = r.failed.length ? `; NOT finished: ${r.failed.length} step(s) failed` : "";
  return `erased …${tail}: ${parts.join(", ")}${kept}${failed}`;
}

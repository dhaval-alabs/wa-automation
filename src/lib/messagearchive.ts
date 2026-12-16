// The message archive: old messages out of the database, still readable.
//
// ── Why ─────────────────────────────────────────────────────────────────────
// wa_conv_messages is the largest table and grows with every chat. Search and
// reports only need recent months, so a database row older than the plan's
// fast-search period (planlimits fastSearchMonths: 12, or 24 with Extended
// history) is costing database storage for nothing. It moves to a compressed
// file in the private R2 archive bucket instead, at a fraction of the price.
//
// ── What the business sees ──────────────────────────────────────────────────
// Nothing missing. Live Chat tops a conversation up from the archive, the data
// export includes archived messages, deleting a business deletes its archive.
// Fast search and reports cover the recent months, which the plan says.
//
// ── Order, so nothing is ever lost ──────────────────────────────────────────
//   1. write the file to R2, signed over its SHA-256 (R2 rejects a different
//      body), and confirm its size with a HEAD
//   2. insert the index row (wa_message_archive, 0128)
//   3. only then delete the messages, by id, for that business
// A failure before 3 leaves the messages where they were. A failure during 3
// leaves some rows in both places; the next run archives them again into a new
// file and the reader de-duplicates by message id.
//
// ── Switches ────────────────────────────────────────────────────────────────
// Off until MESSAGE_ARCHIVE=on AND the R2 archive bucket is configured. The
// company tenant is never archived (its reports and integrations read its full
// history). Unscoped like the rest of housekeeping: every query names its
// business explicitly.

import { gzipSync, gunzipSync } from "node:zlib";
import { createHash } from "node:crypto";
import { serviceDb, db } from "./supabase";
import { getConvHistory, convMessageOf, type ConvMessage } from "./store";
import { COMPANY_TENANT_ID } from "./tenant";
import { limitsFor } from "./planlimits";
import { r2Target, putObject, headObject, getObject, listKeys, deleteObjects } from "./objectstore";

export const MAX_ARCHIVE_MESSAGES_PER_RUN = 20_000;
const PAGE = 1000;   // PostgREST returns at most 1,000 rows per request

const sha256 = (d: Uint8Array) => createHash("sha256").update(d).digest("hex");

/** Archiving runs only when switched on and the archive bucket exists. */
export function archiveEnabled(): boolean {
  return (process.env.MESSAGE_ARCHIVE ?? "").trim() === "on" && !!r2Target("archive");
}

/**
 * Screens look in the archive when MESSAGE_ARCHIVE is "on", or "read" (stop
 * archiving new messages but keep showing archived ones). Unset means no
 * archive was ever written, so Live Chat makes no extra queries at all.
 * Once archiving has run, never unset it: use "read".
 */
export function archiveReadable(): boolean {
  const v = (process.env.MESSAGE_ARCHIVE ?? "").trim();
  return (v === "on" || v === "read") && !!r2Target("archive");
}

/** Subtract whole calendar months. */
function monthsBefore(now: number, months: number): Date {
  const d = new Date(now);
  d.setUTCMonth(d.getUTCMonth() - months);
  return d;
}

/** The object key for one archive file. Only ever under the business's own folder. */
export function archiveKey(tenantId: string, conversationId: string, firstAt: string, sha: string): string {
  const stamp = new Date(firstAt).toISOString().replace(/[-:.]/g, "").replace("T", "-").slice(0, 15);
  return `a/${tenantId}/${conversationId}/${stamp}-${sha.slice(0, 12)}.jsonl.gz`;
}

/** Messages as one gzipped JSON-lines file. */
export function packMessages(rows: Record<string, unknown>[]): Uint8Array {
  return new Uint8Array(gzipSync(Buffer.from(rows.map(r => JSON.stringify(r)).join("\n") + "\n", "utf8")));
}

export function unpackMessages(data: Uint8Array): Record<string, unknown>[] {
  return gunzipSync(Buffer.from(data)).toString("utf8").split("\n").filter(Boolean).map(l => JSON.parse(l) as Record<string, unknown>);
}

export interface ArchiveReport { ran: boolean; reason?: string; files: number; messages: number; errors: number }

/** Archive one conversation's batch of old messages. Returns how many were moved out, or null on failure. */
async function archiveBatch(tenantId: string, conversationId: string, rows: Record<string, unknown>[]): Promise<number | null> {
  const t = r2Target("archive");
  if (!t || !rows.length) return null;
  const db = serviceDb();
  const data = packMessages(rows);
  const sha = sha256(data);
  const firstAt = String(rows[0].created_at), lastAt = String(rows[rows.length - 1].created_at);
  const key = archiveKey(tenantId, conversationId, firstAt, sha);

  // 1. The file, verified.
  await putObject(t, key, data, { contentType: "application/gzip", sha256: sha });
  const head = await headObject(t, key);
  if (!head || head.size !== data.byteLength) return null;

  // 2. The index row. If it cannot be written, the file is removed and the messages stay.
  const { error: idxErr } = await db.from("wa_message_archive").insert({
    tenant_id: tenantId, conversation_id: conversationId, object_key: key,
    first_at: firstAt, last_at: lastAt, message_count: rows.length, bytes: data.byteLength, sha256: sha,
  });
  if (idxErr) { await deleteObjects(t, [key]).catch(() => undefined); return null; }

  // 3. Only now, the database rows, by id and business.
  const ids = rows.map(r => String(r.id));
  for (let i = 0; i < ids.length; i += 200) {
    const { error } = await db.from("wa_conv_messages").delete().eq("tenant_id", tenantId).in("id", ids.slice(i, i + 200));
    if (error) return null;   // the rest stay in both places; the reader de-duplicates
  }
  return rows.length;
}

/** The daily run, called from storage housekeeping. */
export async function runMessageArchive(opts: { now?: number; deadlineAt?: number } = {}): Promise<ArchiveReport> {
  const report: ArchiveReport = { ran: false, files: 0, messages: 0, errors: 0 };
  if (!archiveEnabled()) return { ...report, reason: "off" };
  const now = opts.now ?? Date.now();
  const timeLeft = () => !opts.deadlineAt || Date.now() < opts.deadlineAt;
  const db = serviceDb();
  report.ran = true;

  const { data: tenants } = await db.from("tenants").select("id").is("deleted_at", null);
  let budget = MAX_ARCHIVE_MESSAGES_PER_RUN;
  for (const { id: tenantId } of (tenants ?? []) as { id: string }[]) {
    if (tenantId === COMPANY_TENANT_ID) continue;
    if (budget <= 0 || !timeLeft()) break;
    const months = (await limitsFor(tenantId)).fastSearchMonths;
    if (months === null) continue;
    const cutoff = monthsBefore(now, months).toISOString();

    while (budget > 0 && timeLeft()) {
      const { data, error } = await db.from("wa_conv_messages").select("*")
        .eq("tenant_id", tenantId).lt("created_at", cutoff)
        .order("conversation_id", { ascending: true }).order("created_at", { ascending: true })
        .limit(Math.min(PAGE, budget));
      if (error || !data?.length) break;
      const byConv = new Map<string, Record<string, unknown>[]>();
      for (const r of data as Record<string, unknown>[]) {
        const c = String(r.conversation_id);
        if (!byConv.has(c)) byConv.set(c, []);
        byConv.get(c)!.push(r);
      }
      let movedThisPage = 0;
      for (const [conversationId, rows] of byConv) {
        try {
          const moved = await archiveBatch(tenantId, conversationId, rows);
          if (moved === null) report.errors++;
          else { report.files++; report.messages += moved; movedThisPage += moved; }
        } catch { report.errors++; }
        budget -= rows.length;
      }
      // Nothing moved on a full page means every batch failed: stop rather than spin.
      if (!movedThisPage || data.length < PAGE) break;
    }
  }
  console.log(JSON.stringify({ tag: "message_archive", ...report }));
  return report;
}

// ── Reading ─────────────────────────────────────────────────────────────────

/**
 * The newest `limit` archived messages of one conversation, oldest first.
 * Files are read newest first and only as many as needed. A file whose bytes
 * no longer match its recorded SHA-256 is skipped, never shown.
 */
export async function archivedMessages(conversationId: string, limit: number, opts: { tenantId: string }): Promise<Record<string, unknown>[]> {
  const t = r2Target("archive");
  if (!t || limit <= 0 || !opts.tenantId) return [];
  const { data, error } = await serviceDb().from("wa_message_archive").select("object_key, sha256, tenant_id")
    .eq("conversation_id", conversationId).eq("tenant_id", opts.tenantId)
    .order("last_at", { ascending: false }).limit(50);
  if (error || !data?.length) return [];
  const seen = new Set<string>();
  const out: Record<string, unknown>[] = [];
  for (const f of data as { object_key: string; sha256: string; tenant_id: string }[]) {
    if (out.length >= limit) break;
    if (!f.object_key.startsWith(`a/${f.tenant_id}/`)) continue;   // never outside its own business's folder
    const bytes = await getObject(t, f.object_key).catch(() => null);
    if (!bytes || sha256(bytes) !== f.sha256) continue;
    for (const m of unpackMessages(bytes)) {
      const id = String(m.id);
      if (!seen.has(id)) { seen.add(id); out.push(m); }
    }
  }
  out.sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)));
  return out.slice(-limit);
}

/**
 * A conversation's history for screens that show it (Live Chat, the CRM
 * thread): the database's newest `limit` messages, topped up from the archive
 * when the conversation is longer than what the database still holds.
 *
 * Server only. Lives here, not in store.ts, because store.ts also reaches
 * browser bundles and this module needs node:zlib.
 *
 * The archive is read with the service client, so the business comes from the
 * conversation as THIS caller's scoped client sees it: a conversation id from
 * another business finds nothing and gets no top-up. Never used on the AI's
 * reply path, which reads the last few messages and must stay fast.
 */
export async function historyWithArchive(conversationId: string, limit: number): Promise<ConvMessage[]> {
  const rows = await getConvHistory(conversationId, limit);
  if (rows.length >= limit || !archiveReadable()) return rows;
  try {
    const { data: conv } = await db().from("wa_conversations").select("id, tenant_id").eq("id", conversationId).maybeSingle();
    const tenantId = (conv as { tenant_id?: string } | null)?.tenant_id;
    if (!tenantId) return rows;
    const have = new Set(rows.map(r => r.id));
    const older = (await archivedMessages(conversationId, limit - rows.length, { tenantId }))
      .filter(m => !have.has(String(m.id))).map(convMessageOf);
    return [...older, ...rows];
  } catch {
    return rows;   // the archive is unreachable: show what the database holds
  }
}

/** Every archived message of one business (the data export). */
export async function allArchivedMessages(tenantId: string): Promise<{ rows: Record<string, unknown>[]; unreadable: number }> {
  const t = r2Target("archive");
  if (!t) return { rows: [], unreadable: 0 };
  const rows: Record<string, unknown>[] = [];
  const seen = new Set<string>();
  let unreadable = 0;
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await serviceDb().from("wa_message_archive").select("object_key, sha256")
      .eq("tenant_id", tenantId).order("first_at", { ascending: true }).range(from, from + PAGE - 1);
    if (error) throw new Error(`wa_message_archive: ${error.message}`);
    for (const f of (data ?? []) as { object_key: string; sha256: string }[]) {
      if (!f.object_key.startsWith(`a/${tenantId}/`)) continue;
      const bytes = await getObject(t, f.object_key).catch(() => null);
      if (!bytes || sha256(bytes) !== f.sha256) { unreadable++; continue; }
      for (const m of unpackMessages(bytes)) { const id = String(m.id); if (!seen.has(id)) { seen.add(id); rows.push(m); } }
    }
    if (!data || data.length < PAGE) break;
  }
  return { rows, unreadable };
}

/** Delete every archive file of one business (tenant purge). The index rows go with the purge. */
/**
 * Delete some of one business's archive files — erasing one person
 * (personerase.ts). Only keys inside that business's own folder are touched.
 * Throws when the archive store is not configured or refuses, so the caller
 * stops before deleting the index rows that are the only way back to them.
 */
export async function deleteConversationArchive(tenantId: string, keys: string[]): Promise<number> {
  if (!/^[0-9a-f-]{36}$/i.test(tenantId)) throw new Error("not a business id");
  const own = keys.filter(k => k.startsWith(`a/${tenantId}/`));
  if (!own.length) return 0;
  const t = r2Target("archive");
  if (!t) throw new Error("the archive store is not configured, so its files could not be removed");
  await deleteObjects(t, own);
  return own.length;
}

export async function deleteTenantArchive(tenantId: string): Promise<number> {
  const t = r2Target("archive");
  if (!t || !/^[0-9a-f-]{36}$/i.test(tenantId)) return 0;
  const keys = await listKeys(t, `a/${tenantId}/`, 1_000_000);
  await deleteObjects(t, keys);
  return keys.length;
}

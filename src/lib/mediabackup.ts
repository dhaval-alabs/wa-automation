// The nightly backup: every stored file copied to Backblaze B2.
//
// Runs inside the daily storage housekeeping (retention.ts), unscoped, with
// every query naming its business. It works through the ledger rows that have
// no backed_up_at stamp (0127), oldest first, bounded by count, bytes and the
// cron's deadline, so a large first run simply continues the next night.
//
// For each file:
//   1. read the bytes from wherever they live (Supabase or R2)
//   2. check they still hash to the ledger's SHA-256; if not, skip and report,
//      never back up a file that is not what the ledger says it is
//   3. write them to the same path in B2, signed over that SHA-256, so B2
//      itself rejects a copy that arrives different
//   4. stamp backed_up_at
//
// A removed file's backup copy is removed with it (mediastore.removeBackupCopies),
// so the backup never keeps customer files past the plan's retention.

import { serviceDb } from "./supabase";
import { b2Target, putObject, getObject, r2Target } from "./objectstore";
import { fingerprint, MEDIA_BUCKET, r2Ready, type BackendName } from "./mediastore";

export const MAX_BACKUP_FILES_PER_RUN = 1000;
export const MAX_BACKUP_BYTES_PER_RUN = 1024 * 1024 * 1024;   // 1 GB a night; a backlog continues tomorrow

export interface BackupReport { ran: boolean; reason?: string; copied: number; bytes: number; mismatched: number; errors: number }

interface Row { tenant_id: string; sha256: string; path: string; backend: BackendName; bytes: number; mime: string }

async function readBytes(row: Row): Promise<Uint8Array | null> {
  if (row.backend === "r2") {
    const t = r2Ready() ? r2Target("media") : null;
    return t ? getObject(t, row.path) : null;
  }
  const { data, error } = await serviceDb().storage.from(MEDIA_BUCKET).download(row.path);
  return error || !data ? null : new Uint8Array(await data.arrayBuffer());
}

export async function runMediaBackup(opts: { deadlineAt?: number; now?: number } = {}): Promise<BackupReport> {
  const report: BackupReport = { ran: false, copied: 0, bytes: 0, mismatched: 0, errors: 0 };
  const b2 = b2Target();
  if (!b2) return { ...report, reason: "not_configured" };
  const timeLeft = () => !opts.deadlineAt || Date.now() < opts.deadlineAt;
  const db = serviceDb();
  const nowIso = new Date(opts.now ?? Date.now()).toISOString();

  const { data, error } = await db.from("wa_media_files")
    .select("tenant_id, sha256, path, backend, bytes, mime")
    .is("backed_up_at", null).order("first_stored_at", { ascending: true }).limit(MAX_BACKUP_FILES_PER_RUN);
  if (error) return { ...report, reason: /backed_up_at/.test(error.message) ? "migration_0127_pending" : "ledger_unavailable" };
  report.ran = true;

  for (const row of (data ?? []) as Row[]) {
    if (!timeLeft() || report.bytes >= MAX_BACKUP_BYTES_PER_RUN) break;
    try {
      const bytes = await readBytes(row);
      if (!bytes) { report.errors++; continue; }
      if (fingerprint(bytes) !== row.sha256) { report.mismatched++; continue; }
      await putObject(b2, row.path, bytes, { contentType: row.mime || "application/octet-stream", sha256: row.sha256 });
      const { error: stampErr } = await db.from("wa_media_files").update({ backed_up_at: nowIso })
        .eq("tenant_id", row.tenant_id).eq("sha256", row.sha256);
      if (stampErr) { report.errors++; continue; }
      report.copied++;
      report.bytes += bytes.byteLength;
    } catch {
      report.errors++;
    }
  }
  console.log(JSON.stringify({ tag: "media_backup", ...report }));
  return report;
}

// Daily storage and database housekeeping, for every business.
//
// Runs once and unscoped from the cron (like pruneEphemeral), self-gated to
// once a day. Every query names its business explicitly.
//
// Files (only source = 'chat'; portal uploads are never removed automatically):
//   - older than the plan's file retention since they were last used → removed
//   - voice notes older than the plan's voice retention → removed (transcript stays)
//   The order is: delete the object, THEN mark its messages "file removed",
//   THEN drop the ledger row. If the delete fails nothing is marked, so a
//   message never says "removed" about a file that is still there.
//   The company tenant has no retention (planlimits.ts) and is skipped.
// Database:
//   - send records older than 180 days → daily totals (send_log_rollup, 0125)
//   - AI answer cache unused for 30 days
//   - OTP records 7 days after their last send (a code itself lives 10 minutes)
//   - chatbot flow sessions idle for 90 days
//   - browser uploads left unfinished in private staging for over a day

import { serviceDb } from "./supabase";
import { getPlatformSetting, setPlatformSetting } from "./platformsettings";
import { limitsFor, type Limits } from "./planlimits";
import { backendFor, removeBackupCopies, supabaseBackend, MEDIA_BUCKET, STAGING_BUCKET, type BackendName } from "./mediastore";
import { encodeKey } from "./objectstore";
import { runMediaBackup } from "./mediabackup";
import { runMessageArchive } from "./messagearchive";

const DAY = 86_400_000;
const LAST_RUN_KEY = "storage_housekeeping_last_run";
const EVERY_MS = 20 * 3600_000;          // "daily", with slack for cron timing
const MAX_FILES_PER_RUN = 500;

export const SEND_LOG_KEEP_DAYS = 180;
export const AI_CACHE_KEEP_DAYS = 30;
export const OTP_KEEP_DAYS = 7;
export const FLOW_SESSION_KEEP_DAYS = 90;
export const STAGING_KEEP_MS = DAY;

/** Subtract whole calendar months (retention is "12 months", not "360 days"). */
export function monthsAgo(now: number, months: number): Date {
  const d = new Date(now);
  d.setUTCMonth(d.getUTCMonth() - months);
  return d;
}

/** The two cut-offs for a business, or null when nothing of theirs ever expires. */
export function cutoffsFor(limits: Limits, now: number): { files: Date | null; voice: Date | null } | null {
  const files = limits.fileRetentionMonths === null ? null : monthsAgo(now, limits.fileRetentionMonths);
  const voiceOnly = limits.voiceRetentionDays === null ? null : new Date(now - limits.voiceRetentionDays * DAY);
  // A voice note is also a file, so whichever rule removes it first applies:
  // the LATER of the two cut-off dates.
  const voice = files && voiceOnly ? new Date(Math.max(files.getTime(), voiceOnly.getTime())) : (voiceOnly ?? files);
  if (!files && !voice) return null;
  return { files, voice };
}

interface FileRow { sha256: string; path: string; backend: BackendName }

export interface HousekeepingReport {
  ran: boolean; reason?: string;
  filesRemoved: number; messagesMarked: number; fileErrors: number;
  sendRowsRolledUp: number; aiCacheDeleted: number; otpDeleted: number; flowSessionsDeleted: number; stagingCleared: number;
  backupCopied: number; backupErrors: number; backupSkipped?: string;
  messagesArchived: number; archiveErrors: number;
}

const empty = (): HousekeepingReport => ({ ran: false, filesRemoved: 0, messagesMarked: 0, fileErrors: 0, sendRowsRolledUp: 0, aiCacheDeleted: 0, otpDeleted: 0, flowSessionsDeleted: 0, stagingCleared: 0, backupCopied: 0, backupErrors: 0, messagesArchived: 0, archiveErrors: 0 });

async function expiredFiles(tenantId: string, cut: { files: Date | null; voice: Date | null }, limit: number): Promise<FileRow[]> {
  const db = serviceDb();
  const out: FileRow[] = [];
  if (cut.files) {
    const { data } = await db.from("wa_media_files").select("sha256, path, backend")
      .eq("tenant_id", tenantId).eq("source", "chat").not("mime", "like", "audio/%")
      .lt("last_used_at", cut.files.toISOString()).limit(limit);
    out.push(...((data ?? []) as FileRow[]));
  }
  if (cut.voice && out.length < limit) {
    const { data } = await db.from("wa_media_files").select("sha256, path, backend")
      .eq("tenant_id", tenantId).eq("source", "chat").like("mime", "audio/%")
      .lt("last_used_at", cut.voice.toISOString()).limit(limit - out.length);
    out.push(...((data ?? []) as FileRow[]));
  }
  return out;
}

/** A value inside a PostgREST or() filter: double-quoted, so commas and brackets in a name cannot break the filter. */
export function quoted(v: string): string {
  return `"${v.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
}

/** Remove one file for one business. Returns how many messages were marked, or null if the delete failed. */
async function removeFile(tenantId: string, row: FileRow, nowIso: string): Promise<number | null> {
  const backend = backendFor(row.backend);
  if (!backend) return null;
  try {
    await backend.remove([row.path]);
    // A file moved to R2 keeps its Supabase copy until every old link has
    // been re-pointed, and old messages still open it there. Expiring the
    // file removes that copy too, or it would outlive the plan's retention.
    if (row.backend === "r2") await supabaseBackend.remove([row.path]);
  } catch { return null; }
  // The backup copy follows the original: a file removed under the plan's
  // retention must not live on in the backup.
  await removeBackupCopies([row.path]);
  const db = serviceDb();
  // A message may link to either copy: …/wa-uploads/<path> on Supabase, or
  // https://media.<domain>/<path> on R2. Both links end with the same path.
  const { data } = await db.from("wa_conv_messages")
    .update({ media_url: null, media_removed_at: nowIso })
    .eq("tenant_id", tenantId)
    .or(`media_url.like.${quoted(`%/${MEDIA_BUCKET}/${row.path}`)},media_url.like.${quoted(`%/${encodeKey(row.path)}`)}`)
    .select("id");
  await db.from("wa_media_files").delete().eq("tenant_id", tenantId).eq("sha256", row.sha256);
  return data?.length ?? 0;
}

export async function runStorageHousekeeping(opts: { now?: number; force?: boolean; deadlineAt?: number } = {}): Promise<HousekeepingReport> {
  const now = opts.now ?? Date.now();
  const report = empty();
  if (!opts.force) {
    const last = await getPlatformSetting<string>(LAST_RUN_KEY, "");
    if (last && now - Date.parse(last) < EVERY_MS) return { ...report, reason: "not_due" };
  }
  // Stamp BEFORE the work: a failure waits for tomorrow instead of retrying every minute.
  await setPlatformSetting(LAST_RUN_KEY, new Date(now).toISOString());
  report.ran = true;
  const nowIso = new Date(now).toISOString();
  const db = serviceDb();
  const timeLeft = () => !opts.deadlineAt || Date.now() < opts.deadlineAt;

  // ── Files, business by business ──
  const { data: tenants } = await db.from("tenants").select("id").is("deleted_at", null);
  let budget = MAX_FILES_PER_RUN;
  for (const t of (tenants ?? []) as { id: string }[]) {
    if (budget <= 0 || !timeLeft()) break;
    const cut = cutoffsFor(await limitsFor(t.id), now);
    if (!cut) continue;
    for (const row of await expiredFiles(t.id, cut, budget)) {
      if (!timeLeft()) break;
      budget--;
      const marked = await removeFile(t.id, row, nowIso);
      if (marked === null) report.fileErrors++;
      else { report.filesRemoved++; report.messagesMarked += marked; }
    }
  }

  // ── Backup copy to B2 (after removals, so nothing just removed is copied) ──
  try {
    const b = await runMediaBackup({ deadlineAt: opts.deadlineAt, now });
    report.backupCopied = b.copied; report.backupErrors = b.errors + b.mismatched;
    if (b.reason) report.backupSkipped = b.reason;
  } catch { report.backupErrors++; }

  // ── Old messages to the archive (off until MESSAGE_ARCHIVE=on) ──
  try {
    const a = await runMessageArchive({ now, deadlineAt: opts.deadlineAt });
    report.messagesArchived = a.messages; report.archiveErrors = a.errors;
  } catch { report.archiveErrors++; }

  // ── Database ──
  const ago = (days: number) => new Date(now - days * DAY).toISOString();
  try {
    const { data } = await db.rpc("send_log_rollup", { p_before: ago(SEND_LOG_KEEP_DAYS) });
    report.sendRowsRolledUp = Number(data ?? 0);
  } catch { /* function missing until 0125 runs */ }
  try {
    const used = await db.from("wa_semantic_cache").delete().lt("last_used_at", ago(AI_CACHE_KEEP_DAYS)).select("id");
    const never = await db.from("wa_semantic_cache").delete().is("last_used_at", null).lt("created_at", ago(AI_CACHE_KEEP_DAYS)).select("id");
    report.aiCacheDeleted = (used.data?.length ?? 0) + (never.data?.length ?? 0);
  } catch { /* table missing */ }
  try {
    const { data } = await db.from("wa_otp_codes").delete().lt("last_sent_at", ago(OTP_KEEP_DAYS)).select("phone");
    report.otpDeleted = data?.length ?? 0;
  } catch { /* table missing */ }
  try {
    const { data } = await db.from("wa_flow_sessions").delete().lt("updated_at", ago(FLOW_SESSION_KEEP_DAYS)).select("conversation_id");
    report.flowSessionsDeleted = data?.length ?? 0;
  } catch { /* table missing */ }

  // ── Unfinished browser uploads (private staging) ──
  try {
    const staging = db.storage.from(STAGING_BUCKET);
    const owners = await staging.list("", { limit: 1000 });
    const old: string[] = [];
    for (const o of owners.data ?? []) {
      const uploads = await staging.list(o.name, { limit: 1000 });
      for (const u of uploads.data ?? []) {
        const files = await staging.list(`${o.name}/${u.name}`, { limit: 10 });
        for (const f of files.data ?? []) {
          if (f.created_at && now - Date.parse(f.created_at) > STAGING_KEEP_MS) old.push(`${o.name}/${u.name}/${f.name}`);
        }
      }
    }
    for (let i = 0; i < old.length; i += 100) await staging.remove(old.slice(i, i + 100));
    report.stagingCleared = old.length;
  } catch { /* no staging bucket yet */ }

  console.log(JSON.stringify({ tag: "storage_housekeeping", ...report }));
  return report;
}

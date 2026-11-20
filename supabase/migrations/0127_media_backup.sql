-- Nightly backup of stored files to Backblaze B2 (lib/mediabackup.ts).
--
-- Each file in the ledger is copied once, to the same path in the backup
-- bucket, and stamped here when the copy has been accepted. The backup job
-- picks up only rows without a stamp, oldest first, so it resumes where the
-- last run stopped and never re-copies the whole bucket.
--
-- Moving a file between storage backends keeps its path, so its backup stays
-- valid and the stamp is left as it is. Removing a file (retention, or
-- deleting a business) removes its backup copy as well.
--
-- Idempotent: safe to re-run.

alter table wa_media_files add column if not exists backed_up_at timestamptz;

comment on column wa_media_files.backed_up_at is
  'When the file was copied to the backup bucket (B2). NULL = not yet backed up.';

-- The backup job's queue: the not-yet-copied rows, oldest first.
create index if not exists wa_media_files_backup_queue_idx
  on wa_media_files (first_stored_at)
  where backed_up_at is null;

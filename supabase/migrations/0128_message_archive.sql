-- The message archive (lib/messagearchive.ts).
--
-- Messages older than the plan's fast-search period (12 months; 24 with the
-- Extended history add-on) move out of the database into compressed files in
-- the private R2 archive bucket, one file per conversation per run:
--
--   a/<business>/<conversation>/<first message time>-<sha prefix>.jsonl.gz
--
-- Nothing is lost: Live Chat tops a conversation up from the archive, the data
-- export includes archived messages, and deleting a business deletes its
-- archive. What changes is that the database (the expensive part) only holds
-- the recent months, which is what search and reports read.
--
-- This table is the index: which archive files a conversation has, and the
-- time range and count each one covers. A file is written and verified BEFORE
-- its row is inserted, and the messages are deleted only AFTER the row exists.
--
-- Idempotent: safe to re-run.

create table if not exists wa_message_archive (
  id              uuid primary key default gen_random_uuid(),
  tenant_id       uuid not null default coalesce(current_tenant(), '00000000-0000-0000-0000-000000000001'::uuid),
  conversation_id uuid not null references wa_conversations(id) on delete cascade,
  object_key      text not null unique check (char_length(object_key) between 1 and 400),
  first_at        timestamptz not null,
  last_at         timestamptz not null,
  message_count   integer not null check (message_count > 0),
  bytes           bigint not null default 0 check (bytes >= 0),
  sha256          text not null check (sha256 ~ '^[0-9a-f]{64}$'),
  created_at      timestamptz not null default now()
);

create index if not exists wa_message_archive_conv_idx on wa_message_archive (conversation_id, last_at desc);
create index if not exists wa_message_archive_tenant_idx on wa_message_archive (tenant_id);

comment on table wa_message_archive is
  'Index of archived message files (R2 archive bucket). One row per file; the messages it holds are no longer in wa_conv_messages.';

alter table wa_message_archive enable row level security;
drop policy if exists tenant_isolation on wa_message_archive;
create policy tenant_isolation on wa_message_archive for all to authenticated
  using (tenant_id = current_tenant())
  with check (tenant_id = current_tenant());

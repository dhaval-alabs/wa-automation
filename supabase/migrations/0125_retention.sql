-- Retention: keep files and supporting rows only as long as the plan says.
--
-- 1. Where a stored file came from. Retention only ever removes CHAT files
--    (customer files, phone-app echoes, Live Chat attachments). Files uploaded
--    in the portal (brochures, flow media, campaign images, icons) are business
--    assets referenced from flows, templates and JSON we cannot reliably scan,
--    so they are never removed automatically. They still count toward storage.
-- 2. A message whose file was removed keeps its text, caption and type, and
--    records when the file went, so Live Chat can say so instead of a dead link.
-- 3. Daily send totals: per-send records older than 180 days are rolled up into
--    one row per business per day, then deleted. Analytics reads the totals for
--    old dates, so charts and "all time" numbers do not change.
-- 4. The contacts attributes index becomes jsonb_path_ops: smaller, and it still
--    serves the only query that uses it (audience filter, attributes @> {...}).
--
-- Safe to re-run.

-- ── 1. File source ──────────────────────────────────────────────────────────

alter table wa_media_files
  add column if not exists source text not null default 'chat' check (source in ('chat', 'upload'));

-- Files registered before this column existed: the old top-level paths are
-- portal uploads (the old upload route saved them there), so they are assets.
-- The old file/, img/, voice/, vid/ folders and t/... came from conversations.
update wa_media_files set source = 'upload'
 where source = 'chat' and path !~ '^(t/|file/|img/|voice/|vid/)';

comment on column wa_media_files.source is
  'chat = arrived in a conversation (retention applies); upload = uploaded in the portal (never removed automatically).';

-- The ledger function gains p_source. The 6-argument version is dropped so
-- PostgREST never has two candidates for the same call.
drop function if exists media_record(uuid, text, text, text, bigint, text);

create or replace function media_record(
  p_tenant uuid, p_sha text, p_path text, p_backend text, p_bytes bigint, p_mime text, p_source text default 'chat'
) returns table (out_path text, out_backend text, existed boolean)
language plpgsql as $$
declare r record;
begin
  -- A portal upload of bytes first seen in a chat is promoted to 'upload'
  -- (never auto-removed); the reverse never demotes.
  update wa_media_files
     set use_count = use_count + 1, last_used_at = now(),
         source = case when p_source = 'upload' then 'upload' else source end
   where tenant_id = p_tenant and sha256 = p_sha
  returning path, backend into r;
  if found then
    out_path := r.path; out_backend := r.backend; existed := true; return next; return;
  end if;

  insert into wa_media_files (tenant_id, sha256, path, backend, bytes, mime, source)
  values (p_tenant, p_sha, p_path, p_backend, greatest(coalesce(p_bytes, 0), 0), coalesce(p_mime, ''),
          case when p_source = 'upload' then 'upload' else 'chat' end)
  on conflict (tenant_id, sha256) do nothing;
  if found then
    out_path := p_path; out_backend := p_backend; existed := false; return next; return;
  end if;

  select path, backend into r from wa_media_files where tenant_id = p_tenant and sha256 = p_sha;
  out_path := r.path; out_backend := r.backend; existed := true; return next;
end $$;

revoke all on function media_record(uuid, text, text, text, bigint, text, text) from public, anon, authenticated;
grant execute on function media_record(uuid, text, text, text, bigint, text, text) to service_role;

-- Retention reads one business's chat files by age.
create index if not exists wa_media_files_retention_idx on wa_media_files (tenant_id, source, last_used_at);

-- ── 2. Removed files ────────────────────────────────────────────────────────

alter table wa_conv_messages add column if not exists media_removed_at timestamptz;
comment on column wa_conv_messages.media_removed_at is
  'When the attached file was removed under the plan''s retention. The message itself is never removed.';

-- ── 3. Daily send totals ────────────────────────────────────────────────────

create table if not exists wa_send_daily (
  tenant_id uuid not null default coalesce(current_tenant(), '00000000-0000-0000-0000-000000000001'::uuid),
  day       date not null,                 -- the business day in India (Asia/Kolkata)
  sent      integer not null default 0,    -- same counting as analytics: read and delivered imply sent
  delivered integer not null default 0,
  read      integer not null default 0,
  failed    integer not null default 0,
  primary key (tenant_id, day)
);
comment on table wa_send_daily is
  'Per-send records (wa_send_log) older than 180 days, rolled up per business per day. Analytics adds these for old dates.';

alter table wa_send_daily enable row level security;
drop policy if exists tenant_isolation on wa_send_daily;
create policy tenant_isolation on wa_send_daily for all to authenticated
  using (tenant_id = current_tenant())
  with check (tenant_id = current_tenant());

-- Roll up and delete, in one statement, so a row is never both counted and kept
-- or deleted and not counted. Returns how many send records were rolled up.
create or replace function send_log_rollup(p_before timestamptz) returns integer
language plpgsql as $$
declare n integer;
begin
  with gone as (
    delete from wa_send_log where sent_at < p_before
    returning tenant_id, sent_at, status
  ), agg as (
    select tenant_id, (sent_at at time zone 'Asia/Kolkata')::date as day,
           count(*) filter (where status in ('sent', 'delivered', 'read'))::int as sent,
           count(*) filter (where status in ('delivered', 'read'))::int        as delivered,
           count(*) filter (where status = 'read')::int                         as read,
           count(*) filter (where status = 'failed')::int                       as failed,
           count(*)::int as rows
      from gone group by 1, 2
  ), ins as (
    insert into wa_send_daily (tenant_id, day, sent, delivered, read, failed)
    select tenant_id, day, sent, delivered, read, failed from agg
    on conflict (tenant_id, day) do update set
      sent = wa_send_daily.sent + excluded.sent, delivered = wa_send_daily.delivered + excluded.delivered,
      read = wa_send_daily.read + excluded.read, failed = wa_send_daily.failed + excluded.failed
    returning 1
  )
  select coalesce(sum(rows), 0) into n from agg;
  return n;
end $$;

revoke all on function send_log_rollup(timestamptz) from public, anon, authenticated;
grant execute on function send_log_rollup(timestamptz) to service_role;

-- ── 4. Leaner contacts index ────────────────────────────────────────────────

create index if not exists contacts_attributes_path_idx on contacts using gin (attributes jsonb_path_ops);
drop index if exists contacts_attributes_idx;

-- The file ledger: one row per distinct file a business has stored.
--
-- Why it exists: on 18 Nov 2026 the bucket held 4,424 files (7.8 GB) of which
-- only 450 MB was unique. A dozen brochures sent from the WhatsApp Business app
-- came back as coexistence echoes and were saved again under a new random name
-- on every send (one 3 MB PDF 755 times). Files are now stored by a fingerprint
-- of their content, per business, and this table is how a second copy of the
-- same bytes is recognised and pointed at the first.
--
-- It also answers "how much does this business store?", which the bucket
-- cannot: the old folders were by file type, not by business.
--
-- Two businesses never share a row or a stored file, even for identical bytes:
-- the key is (tenant_id, sha256), and deleting a business deletes its rows.
--
-- Safe to re-run.

create table if not exists wa_media_files (
  tenant_id       uuid not null default coalesce(current_tenant(), '00000000-0000-0000-0000-000000000001'::uuid),
  sha256          text not null check (sha256 ~ '^[0-9a-f]{64}$'),
  -- Where the bytes live, relative to the backend's bucket.
  path            text not null check (char_length(path) between 1 and 400),
  backend         text not null default 'supabase' check (backend in ('supabase', 'r2')),
  bytes           bigint not null default 0 check (bytes >= 0),
  mime            text not null default '',
  -- How many times this business has stored these bytes (first store = 1).
  use_count       integer not null default 1 check (use_count >= 1),
  first_stored_at timestamptz not null default now(),
  last_used_at    timestamptz not null default now(),
  primary key (tenant_id, sha256)
);

-- Retention and the storage meter read one business's files by age.
create index if not exists wa_media_files_tenant_used_idx on wa_media_files (tenant_id, last_used_at);

comment on table wa_media_files is
  'One row per distinct file (by SHA-256) a business has stored. Re-sends of the same bytes reuse the row and the stored object.';

alter table wa_media_files enable row level security;
drop policy if exists tenant_isolation on wa_media_files;
create policy tenant_isolation on wa_media_files for all to authenticated
  using (tenant_id = current_tenant())
  with check (tenant_id = current_tenant());

-- Record a store, or reuse an earlier one, in one step.
--
-- Returns the canonical path and backend for these bytes in this business:
-- the existing row's if there is one (existed = true, use_count bumped), else
-- the path just written (existed = false). Two concurrent stores of the same
-- new file both end up pointing at whichever row won the insert.
create or replace function media_record(
  p_tenant uuid, p_sha text, p_path text, p_backend text, p_bytes bigint, p_mime text
) returns table (out_path text, out_backend text, existed boolean)
language plpgsql as $$
declare r record;
begin
  update wa_media_files
     set use_count = use_count + 1, last_used_at = now()
   where tenant_id = p_tenant and sha256 = p_sha
  returning path, backend into r;
  if found then
    out_path := r.path; out_backend := r.backend; existed := true; return next; return;
  end if;

  insert into wa_media_files (tenant_id, sha256, path, backend, bytes, mime)
  values (p_tenant, p_sha, p_path, p_backend, greatest(coalesce(p_bytes, 0), 0), coalesce(p_mime, ''))
  on conflict (tenant_id, sha256) do nothing;
  if found then
    out_path := p_path; out_backend := p_backend; existed := false; return next; return;
  end if;

  -- Lost a race with a concurrent insert of the same bytes: use the winner.
  select path, backend into r from wa_media_files where tenant_id = p_tenant and sha256 = p_sha;
  out_path := r.path; out_backend := r.backend; existed := true; return next;
end $$;

-- Only the server calls this, with a tenant it resolved itself. A signed-in
-- browser must not be able to write rows for another business through it.
revoke all on function media_record(uuid, text, text, text, bigint, text) from public, anon, authenticated;
grant execute on function media_record(uuid, text, text, text, bigint, text) to service_role;

-- 0096_tenant_deletion.sql — offboarding a business, in two stages.
--
-- ── What did not exist ──────────────────────────────────────────────────────
--
-- tenantadmin.ts could create a tenant and update one. There was no way to
-- remove one. A customer who left stayed in the database forever, which is a
-- problem in three directions at once: they cannot exercise a deletion right
-- under the DPDP Act or the GDPR, Mindbird cannot answer Meta's data-handling
-- questions honestly, and their conversations sit in a live system nobody is
-- paying for.
--
-- ── Why two stages and not one statement ────────────────────────────────────
--
-- A delete button that immediately destroys a business's entire history is one
-- misclick from an unrecoverable incident, and the person clicking it is
-- usually acting on an email from somebody who might change their mind.
--
--   Stage 1 — REQUESTED. deleted_at is set and the tenant is cancelled.
--             Sending stops, sign-in stops, the workspace goes dark. Not one
--             row is destroyed, so the whole thing is reversible with a single
--             update for as long as the window lasts.
--
--   Stage 2 — PURGED. Every row belonging to the tenant is deleted and the
--             tenants row is kept as an anonymised tombstone.
--
-- The tombstone is deliberate. The audit trail refers to the tenant by id, and
-- billing history has to survive an account closing, so deleting the row
-- outright would orphan both. What it keeps is an id, a timestamp and a
-- status — nothing that identifies the business.
--
-- ── Why the purge is never automatic ────────────────────────────────────────
--
-- Nothing in this schema or in the cron deletes a tenant's data on a timer.
-- The window makes a tenant ELIGIBLE; a person still has to decide. An
-- automatic hard delete is a process that destroys customer data while nobody
-- is watching, and the first time it goes wrong is the first time anyone looks
-- at it.
--
-- ── Why the purge walks the catalogue instead of listing tables ─────────────
--
-- There are around sixty tenant-scoped tables and more arrive with most
-- features. A hardcoded list is wrong the moment somebody adds a table and
-- forgets this file — and the failure is silent: the purge reports success
-- while leaving that table's rows behind forever. Walking information_schema
-- for a tenant_id column cannot drift.

alter table tenants add column if not exists deleted_at  timestamptz;
alter table tenants add column if not exists purge_after timestamptz;

comment on column tenants.deleted_at is
  'When deletion was requested. Non-null = dark: no sending, no sign-in. Nothing is destroyed until a purge.';
comment on column tenants.purge_after is
  'When the tenant BECOMES eligible for a purge. Eligible is not the same as purged — a person still decides.';

create index if not exists tenants_purge_due_idx
  on tenants (purge_after) where deleted_at is not null;

-- Destroy every row belonging to one tenant. Returns what it deleted, per
-- table, so the audit entry records the actual outcome rather than an
-- assumption that it worked.
create or replace function mindbird_purge_tenant(p_tenant uuid, p_force boolean default false)
returns table (table_name text, rows_deleted bigint)
language plpgsql
as $$
declare
  r record;
  n bigint;
  t tenants%rowtype;
begin
  -- The company operates the platform. Its rows are every number, every
  -- template and every conversation the business itself runs on, and 0083 gave
  -- every pre-tenancy row to it — so this one id must never be purgeable, by
  -- anybody, for any reason, including a bug in the caller.
  if p_tenant = '00000000-0000-0000-0000-000000000001'::uuid then
    raise exception 'refusing to purge the company tenant';
  end if;

  select * into t from tenants where id = p_tenant;
  if not found then
    raise exception 'no such tenant: %', p_tenant;
  end if;

  -- Stage 1 is not optional. A purge can only ever follow a request, so a
  -- caller cannot skip the reversible step even deliberately.
  if t.deleted_at is null then
    raise exception 'tenant % is not marked for deletion', p_tenant;
  end if;

  if not p_force and (t.purge_after is null or t.purge_after > now()) then
    raise exception 'tenant % is not due for purge until %', p_tenant, t.purge_after;
  end if;

  for r in
    select c.table_name as tbl
      from information_schema.columns c
      join information_schema.tables tb
        on tb.table_schema = c.table_schema and tb.table_name = c.table_name
     where c.table_schema = 'public'
       and c.column_name = 'tenant_id'
       and tb.table_type = 'BASE TABLE'
       -- tenants carries the tombstone. tenant_audit records what the OWNER
       -- did to a business, which is exactly the record that must outlive it —
       -- purging it would erase the evidence that the purge happened.
       and c.table_name not in ('tenants', 'tenant_audit')
     order by c.table_name
  loop
    execute format('delete from public.%I where tenant_id = $1', r.tbl) using p_tenant;
    get diagnostics n = row_count;
    if n > 0 then
      table_name := r.tbl;
      rows_deleted := n;
      return next;
    end if;
  end loop;

  -- The tombstone. An id, a timestamp and a status; nothing that says who they
  -- were. The slug is released in a form that cannot collide with a real one.
  -- notes is NOT NULL DEFAULT '' (0089), so it is emptied rather than nulled.
  -- gstin, billing_email and place_of_supply all identify the business and all
  -- go; plan and the billing dates stay, because "this id was on Growth until
  -- March" is the history an accountant needs and says nothing about who they
  -- were.
  update tenants
     set name = 'Deleted business',
         slug = 'deleted-' || replace(p_tenant::text, '-', ''),
         status = 'cancelled',
         gstin = null,
         billing_email = null,
         place_of_supply = null,
         notes = '',
         purge_after = null
   where id = p_tenant;
end $$;

revoke all on function mindbird_purge_tenant(uuid, boolean) from public;
grant execute on function mindbird_purge_tenant(uuid, boolean) to service_role;

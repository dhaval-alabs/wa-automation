-- 0098_tenant_id_not_null.sql — stage 3 of tenancy: remove the guess.
--
-- ── The guess this removes ──────────────────────────────────────────────────
--
-- asTenantId() in tenant.ts turns a null tenant_id into the company, and says
-- why: every row was attributed by 0083, so a null means either a deployment
-- where 0083 has not run or a row written by code predating tenancy — and in
-- both cases the row genuinely does belong to the company, because the company
-- is the only tenant there is.
--
-- Its own comment states the expiry date of that reasoning: "The moment a
-- second tenant exists that reasoning expires — a null would then be a row of
-- unknown ownership, and guessing 'company' could show one business another's
-- data."
--
-- This is that moment being made impossible rather than remembered. With the
-- column NOT NULL there is no null to interpret, so the fallback stops being a
-- judgement call and becomes unreachable code.
--
-- ── Why it refuses to guess when guessing would be wrong ────────────────────
--
-- Backfilling nulls to the company is correct while the company is the only
-- tenant. It is a coin toss once a second exists — and the losing outcome is
-- one business's rows filed under another's, which is the precise failure all
-- of 0085 onwards exists to prevent.
--
-- So the migration counts live tenants first. One tenant: backfill and
-- proceed. More than one, with nulls present: refuse, name the tables, and
-- leave the schema untouched for a person to attribute by hand. A migration
-- that stops is a bad afternoon; a migration that guesses wrong is a breach.
--
-- ── What stays nullable, deliberately ───────────────────────────────────────
--
-- tenant_audit. Its tenant_id records which business an OWNER ACTION was
-- about, and some owner actions are about none of them — editing the plan
-- catalogue is recorded with a null, and the owner board reads the whole trail
-- with listTenantAudit(null). It is also the one table 0096's purge spares, for
-- the same reason: it is a record ABOUT tenants, not a record OF one.

-- ── The report, which outlives the migration ────────────────────────────────
--
-- Read-only, and kept permanently so the health board can answer "could stage
-- 3 be applied?" before anybody applies it, and "is anything drifting?"
-- afterwards. A check that only exists inside a migration can only be run by
-- running the migration.
create or replace function mindbird_tenant_id_gaps()
returns table (table_name text, null_rows bigint)
language plpgsql
stable
as $$
declare
  r record;
  n bigint;
begin
  for r in
    select c.table_name as tbl
      from information_schema.columns c
      join information_schema.tables tb
        on tb.table_schema = c.table_schema and tb.table_name = c.table_name
     where c.table_schema = 'public'
       and c.column_name = 'tenant_id'
       and tb.table_type = 'BASE TABLE'
       and c.table_name <> 'tenant_audit'   -- nullable by design; see above
     order by c.table_name
  loop
    execute format('select count(*) from public.%I where tenant_id is null', r.tbl) into n;
    if n > 0 then
      table_name := r.tbl;
      null_rows := n;
      return next;
    end if;
  end loop;
end $$;

revoke all on function mindbird_tenant_id_gaps() from public;
grant execute on function mindbird_tenant_id_gaps() to service_role;

-- ── The change ──────────────────────────────────────────────────────────────
do $$
declare
  company constant uuid := '00000000-0000-0000-0000-000000000001';
  live_tenants int;
  gaps text[];
  r record;
  n bigint;
  total bigint := 0;
begin
  -- "Live" excludes tenants already purged or awaiting deletion: a closed
  -- account cannot be the rightful owner of an unattributed row, so counting
  -- it would block the migration for no reason.
  select count(*) into live_tenants from tenants where deleted_at is null;

  select array_agg(table_name || ' (' || null_rows || ')')
    into gaps
    from mindbird_tenant_id_gaps();

  if gaps is not null and live_tenants > 1 then
    raise exception
      'Refusing to attribute % table(s) with unowned rows while % tenants exist: %. '
      'Attribute them by hand, then re-run this migration. Guessing here files one '
      'business''s data under another.',
      array_length(gaps, 1), live_tenants, array_to_string(gaps, ', ');
  end if;

  for r in
    select c.table_name as tbl
      from information_schema.columns c
      join information_schema.tables tb
        on tb.table_schema = c.table_schema and tb.table_name = c.table_name
     where c.table_schema = 'public'
       and c.column_name = 'tenant_id'
       and tb.table_type = 'BASE TABLE'
       and c.table_name <> 'tenant_audit'
       and c.is_nullable = 'YES'
     order by c.table_name
  loop
    execute format('update public.%I set tenant_id = $1 where tenant_id is null', r.tbl) using company;
    get diagnostics n = row_count;
    total := total + n;
    if n > 0 then
      raise notice 'attributed % row(s) in % to the company', n, r.tbl;
    end if;
    execute format('alter table public.%I alter column tenant_id set not null', r.tbl);
  end loop;

  raise notice 'stage 3 complete: tenant_id is NOT NULL, % row(s) attributed', total;
end $$;

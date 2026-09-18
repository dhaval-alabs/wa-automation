-- 0088_drop_global_unique_keys.sql — remove the global unique keys 0087 kept,
-- so uniqueness finally means "unique within a tenant".
--
-- Phase 2 of 2. RUN THIS ONLY AFTER the code using the per-tenant conflict
-- targets is deployed.
--
-- 0087 added (tenant_id, …) keys and deliberately left the global ones in
-- place, because dropping a key that the running code names in `on conflict`
-- makes the statement fail outright rather than degrade:
--
--   there is no unique or exclusion constraint matching the ON CONFLICT
--   specification
--
-- While both keys exist, either conflict target works and the deploy order does
-- not matter. This migration ends that, so the order does matter here: old code
-- plus this migration means failing contact upserts, and a contact is upserted
-- on every inbound message.
--
-- Until this runs, a second tenant still cannot share a phone number, an email
-- or a settings key with the first. That is the whole point of the change, so
-- this is the migration to apply before onboarding one — not before then.
--
-- ── Safety ───────────────────────────────────────────────────────────────────
--
-- Dropping a unique key cannot fail on data and cannot make an existing row
-- illegal; it only permits rows that were previously refused.
--
-- Each drop is GUARDED on its per-tenant replacement actually existing. Run
-- against a database where 0087 has not been applied, this raises rather than
-- proceeding — otherwise it would strip the last uniqueness from
-- contacts.phone and wa_settings.key and let genuine duplicates in, which no
-- later migration could clean up without choosing rows to delete.

-- ── A. global unique CONSTRAINTS on tenant-local columns ─────────────────────
do $$
declare
  spec record;
  cn   text;
  repl text;
begin
  for spec in
    select * from (values
      ('contacts',            array['phone']),
      ('wa_conversations',    array['phone']),
      ('wa_users',            array['email']),
      ('wa_quick_replies',    array['shortcut']),
      ('wa_ai_functions',     array['name']),
      ('wa_crm_session',      array['kind','phone','channel']),
      ('wa_ads_daily',        array['level','entity_id','day']),
      ('wa_ad_flow_triggers', array['scope','ref_id'])
    ) as t(tbl, cols)
  loop
    if to_regclass(spec.tbl) is null then
      raise notice '0088: table % is not present, skipping', spec.tbl;
      continue;
    end if;

    repl := left(spec.tbl || '_tenant_' || array_to_string(spec.cols, '_') || '_uq', 63);

    select c.conname into cn
      from pg_constraint c
     where c.conrelid = spec.tbl::regclass
       and c.contype = 'u'
       and (select array_agg(a.attname::text order by a.attname)
              from unnest(c.conkey) k
              join pg_attribute a on a.attrelid = c.conrelid and a.attnum = k)
           = (select array_agg(x order by x) from unnest(spec.cols) x)
     limit 1;

    if cn is null then
      raise notice '0088: %(%) already has no global key', spec.tbl, array_to_string(spec.cols, ',');
      continue;
    end if;

    if to_regclass(repl) is null then
      raise exception '0088: refusing to drop % — its per-tenant replacement % does not exist. Apply 0087 first.',
        cn, repl;
    end if;

    execute format('alter table %I drop constraint %I', spec.tbl, cn);
    raise notice '0088: dropped %; %(%) is now unique per tenant only',
      cn, spec.tbl, array_to_string(spec.cols, ',');
  end loop;
end $$;

-- ── B. the demoted primary keys 0087 kept as <table>_<col>_global_uq ─────────
do $$
declare
  spec record;
  cn   text;
begin
  for spec in
    select * from (values
      ('wa_settings',        'key'),
      ('wa_optouts',         'phone'),
      ('wa_flow_arms',       'phone'),
      ('wa_otp_codes',       'phone'),
      ('wa_template_meta',   'template_name'),
      ('wa_ig_follow_gates', 'igsid')
    ) as t(tbl, col)
  loop
    if to_regclass(spec.tbl) is null then
      raise notice '0088: table % is not present, skipping', spec.tbl;
      continue;
    end if;

    cn := left(spec.tbl || '_' || spec.col || '_global_uq', 63);
    if not exists (select 1 from pg_constraint
                    where conrelid = spec.tbl::regclass and conname = cn) then
      raise notice '0088: % already gone', cn;
      continue;
    end if;

    -- The replacement here is the primary key itself, which must already lead
    -- with tenant_id or dropping the global key leaves the column open.
    -- WITH ORDINALITY, and ordered by it. array_agg over a join does not
    -- inherit the array's order, and this comparison is about ORDER: the key
    -- must LEAD with tenant_id. Without the ordinality this read {key,
    -- tenant_id} and refused a 0087 that had in fact been applied.
    if not exists (
      select 1 from pg_constraint c
       where c.conrelid = spec.tbl::regclass and c.contype = 'p'
         and (select array_agg(a.attname::text order by u.ord)
                from unnest(c.conkey) with ordinality as u(attnum, ord)
                join pg_attribute a on a.attrelid = c.conrelid and a.attnum = u.attnum)
             = array['tenant_id', spec.col]
    ) then
      raise exception '0088: refusing to drop % — the primary key of % is not (tenant_id, %). Apply 0087 first.',
        cn, spec.tbl, spec.col;
    end if;

    execute format('alter table %I drop constraint %I', spec.tbl, cn);
    raise notice '0088: dropped %; %.% is now unique per tenant only', cn, spec.tbl, spec.col;
  end loop;
end $$;

-- ── C. the original expression / partial unique indexes ──────────────────────
do $$
declare
  spec record;
begin
  for spec in
    select * from (values
      ('wa_semantic_cache_norm_idx',  'wa_semantic_cache_tenant_norm_idx'),
      ('wa_conversations_handle_idx', 'wa_conversations_tenant_handle_idx'),
      ('wa_batches_name_live_idx',    'wa_batches_tenant_name_live_idx')
    ) as t(old_ix, new_ix)
  loop
    if to_regclass(spec.old_ix) is null then
      raise notice '0088: % already gone', spec.old_ix;
      continue;
    end if;
    if to_regclass(spec.new_ix) is null then
      raise exception '0088: refusing to drop % — its replacement % does not exist. Apply 0087 first.',
        spec.old_ix, spec.new_ix;
    end if;
    execute format('drop index %I', spec.old_ix);
    raise notice '0088: dropped %', spec.old_ix;
  end loop;
end $$;

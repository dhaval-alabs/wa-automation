-- 0086_views_security_invoker.sql — close a cross-tenant leak that RLS alone
-- does not.
--
-- 0085 put an RLS policy on all 59 tenant tables, so a tenant-confined
-- connection is held to its own rows. Views are the exception, and silently.
--
-- Since PostgreSQL 15 a view carries a `security_invoker` option that DEFAULTS
-- TO FALSE, which means the view reads its base tables as the view's OWNER
-- rather than as the caller. The owner here is the migration role, which owns
-- the tables, so the caller's RLS policies are never consulted. Both views
-- below aggregate wa_send_log, which is tenant-scoped — so a confined client
-- querying them would receive EVERY tenant's campaign delivery figures while
-- the same client reading the underlying table correctly saw only its own.
--
-- Reproduced before writing this, on PostgreSQL 16: a two-tenant table returned
-- 1 row through the table and 2 rows through the view, and setting
-- security_invoker=true reduced the view to 1 while leaving the owner's own
-- query returning both.
--
-- Nothing else needs changing: the service role owns the tables and bypasses
-- RLS regardless, so the owner board and cron are unaffected.
--
-- Idempotent, and guarded so a deployment missing 0069 does not fail here.

do $$
declare v text;
begin
  foreach v in array array['wa_campaign_delivery_stats', 'wa_campaign_failure_reasons'] loop
    if to_regclass(v) is null then
      raise notice 'view % not present, skipping', v;
      continue;
    end if;
    execute format('alter view %I set (security_invoker = true)', v);
  end loop;
end $$;

comment on view wa_campaign_delivery_stats is
  'security_invoker=true (0086): reads wa_send_log as the CALLER, so RLS applies. Without it a tenant-confined connection would see every tenant''s figures.';

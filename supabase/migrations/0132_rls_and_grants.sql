-- 0132_rls_and_grants.sql — close the last tables without RLS, and take the
-- server-only SQL functions away from the public API roles.
--
-- Apply AFTER 0131 (it covers 0131's new otp_* signatures by name). Safe on a
-- live database and safe to run again: no data is read or changed, only
-- RLS flags, grants and one table comment. If 0131 is applied later than this,
-- run this file again so the new signatures lose the default grants too.
--
-- ── 1. Row-level security on the three tables that still had none ───────────
--
-- Every other table is behind RLS (0029, 0085, 0109, …). With RLS on and NO
-- policy, the anon and authenticated roles behind the public PostgREST API get
-- zero rows and cannot write; the service role (BYPASSRLS) and table owners are
-- unaffected, which is every reader and writer of these three tables in the app:
--
--   wa_user_2fa     TOTP secrets and backup codes. twofactor.ts and
--                   securityposture.ts read it with serviceDb() only.
--   wa_rate_limits  0094/0109 left it off "so a confined client does not read
--                   zero hits". Nothing reads it through a confined client:
--                   ratelimit.ts calls rate_limit_hit with serviceDb(), and
--                   section 2 below removes the API roles' execute on it. With
--                   RLS off and the default grants, the anon key could read and
--                   reset every counter — i.e. switch the limiter off.
--   wa_addons       the add-on catalogue. Read with serviceDb() only (planlimits,
--                   entitlements, aispend, the storage/AI settings and owner routes).

alter table if exists public.wa_user_2fa    enable row level security;
alter table if exists public.wa_rate_limits enable row level security;
alter table if exists public.wa_addons      enable row level security;

do $$
begin
  if to_regclass('public.wa_rate_limits') is not null then
    comment on table public.wa_rate_limits is
      'Fixed-window request counters. Platform-level, written only by rate_limit_hit through the service role. RLS ON with no policy (0132): the public API roles can neither read nor reset the counters.';
  end if;
end $$;

-- ── 2. Function grants ────────────────────────────────────────────────────────
--
-- Postgres grants EXECUTE on a new function to PUBLIC, and Supabase's default
-- privileges grant it to anon and authenticated explicitly as well. So the
-- earlier "revoke all ... from public" lines (0094, 0096, 0097, 0098) left anon
-- and authenticated able to call rate_limit_hit, ai_usage_hit,
-- mindbird_tenant_id_gaps — and mindbird_purge_tenant — straight from the
-- browser with the public anon key.
--
-- Every overload of each name is handled (looked up in pg_catalog), so the
-- 0059 and 0131 otp_* signatures are both covered and a function that does not
-- exist yet is simply skipped.
--
-- (a) SERVER ONLY — called with serviceDb() and nothing else:
--     revoke from public, anon, authenticated; grant to service_role.
--
-- (b) CONFINED CLIENT — called through db(), which inside a tenant context is
--     tenantDb(): a signed JWT with role `authenticated` (tenantdb.ts). Those
--     callers MUST keep authenticated, so only public and anon lose execute:
--       otp_reserve_send, otp_claim_attempt   otp.ts (db())
--       claim_send_queue                      store.ts (db())
--       kb_match_*, match_kb_*                store.ts scopedSearch (db(), incl. the legacy fallback)
--       semantic_cache_match, match_semantic_cache   router/cache.ts (db())
--       wa_register_click                     links.ts (db())
--       mindbird_tenant_probe                 0092 grants it to authenticated on purpose

do $$
declare
  server_only text[] := array[
    'rate_limit_hit', 'ai_usage_hit', 'mindbird_purge_tenant', 'mindbird_tenant_id_gaps',
    'ai_meter_check', 'ai_spend_record', 'ai_conv_hit',
    'media_record', 'media_usage_bytes', 'send_log_rollup'
  ];
  confined text[] := array[
    'otp_reserve_send', 'otp_claim_attempt', 'claim_send_queue',
    'kb_match_chunks', 'kb_match_chunks_text', 'kb_match_concept_chunks', 'kb_match_concept_chunks_text',
    'match_kb_chunks', 'match_kb_chunks_by_tag', 'match_kb_chunks_text', 'match_kb_chunks_text_by_tag',
    'match_kb_concept_chunks', 'match_kb_concept_chunks_text',
    'semantic_cache_match', 'match_semantic_cache', 'wa_register_click', 'mindbird_tenant_probe'
  ];
  has_anon boolean := exists (select 1 from pg_roles where rolname = 'anon');
  has_auth boolean := exists (select 1 from pg_roles where rolname = 'authenticated');
  has_service boolean := exists (select 1 from pg_roles where rolname = 'service_role');
  f regprocedure;
begin
  for f in
    select p.oid::regprocedure from pg_proc p
     where p.pronamespace = 'public'::regnamespace and p.proname = any(server_only)
  loop
    execute format('revoke all on function %s from public', f);
    if has_anon then execute format('revoke all on function %s from anon', f); end if;
    if has_auth then execute format('revoke all on function %s from authenticated', f); end if;
    if has_service then execute format('grant execute on function %s to service_role', f); end if;
  end loop;

  for f in
    select p.oid::regprocedure from pg_proc p
     where p.pronamespace = 'public'::regnamespace and p.proname = any(confined)
  loop
    execute format('revoke all on function %s from public', f);
    if has_anon then execute format('revoke all on function %s from anon', f); end if;
    if has_auth then execute format('grant execute on function %s to authenticated', f); end if;
    if has_service then execute format('grant execute on function %s to service_role', f); end if;
  end loop;
end $$;

notify pgrst, 'reload schema';

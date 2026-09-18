-- 0085_rls_tenant_isolation.sql — Mindbird phase 2, stage 1: let the DATABASE
-- refuse cross-tenant access.
--
-- 477 query call sites carry no tenant filter. Scoping them by hand means
-- threading a tenant through 43 files and every route, cron job and webhook
-- that calls them — and a filter missed in any one of them is one business
-- reading another's conversations, silently.
--
-- So the rule is enforced where it cannot be forgotten. RLS was already enabled
-- on every table by 0029, whose own comment anticipated this work; it has had no
-- effect so far only because the application connects as the SERVICE ROLE, which
-- has BYPASSRLS. This adds the policies, so a connection carrying a tenant claim
-- is confined to that tenant by Postgres itself.
--
-- ── What this stage does and does NOT change ────────────────────────────────
--
-- Nothing about today's behaviour. Every existing connection is the service role
-- and still bypasses every policy here. The policies only bite once the
-- application starts connecting with a tenant-claimed JWT, which is the next
-- commit.
--
-- Staged deliberately, because the alternative breaks production. Later stages:
--
--   stage 2 — webhooks and cron supply a tenant explicitly. They have no JWT
--             claim (no user), so they keep using the service role, and they
--             must stop relying on the column default below.
--   stage 3 — drop the company fallback from the default and set NOT NULL, so a
--             write with no tenant fails loudly instead of being attributed to
--             whoever the fallback names.
--
-- Doing stage 3 now would misfile every webhook insert under Analytix Labs the
-- moment a second tenant existed, which is the exact failure this whole phase
-- exists to prevent.

-- The tenant of the current request, read from the JWT PostgREST validated.
--
-- Returns NULL when there is no claim — which is the case for the service role.
-- A NULL makes every `tenant_id = current_tenant()` comparison NULL rather than
-- true, so a claimless connection subject to these policies sees NOTHING. That
-- is the right direction to fail, but it is SILENT: the caller gets zero rows,
-- not an error. The application must therefore never rely on emptiness to mean
-- "no data" on a tenant-claimed connection.
-- The setting is emptied to NULL BEFORE the json cast, not after. current_setting
-- with missing_ok returns NULL when the setting was never set, but an EMPTY
-- STRING when it was set to one — and ''::json throws. So an unauthenticated or
-- oddly-shaped request would have made every query raise
-- "invalid input syntax for type json" rather than simply see no rows. Caught by
-- testing this against a real Postgres; it would otherwise have surfaced in
-- production as an unexplained 500 on some requests and not others.
create or replace function current_tenant() returns uuid
language sql stable
as $$
  select nullif(
           nullif(current_setting('request.jwt.claims', true), '')::json ->> 'tenant_id',
           ''
         )::uuid
$$;

comment on function current_tenant() is
  'Tenant uuid from the request JWT, or NULL for a service-role connection with no claim.';

do $$
declare
  t text;
  company constant uuid := '00000000-0000-0000-0000-000000000001';
  missing text[] := '{}';
begin
  foreach t in array array[
    'contacts',
    'kb_chunks',
    'kb_documents',
    'wa_activity_log',
    'wa_ad_campaign_map',
    'wa_ad_drafts',
    'wa_ad_flow_triggers',
    'wa_ad_rules',
    'wa_ads_daily',
    'wa_ai_agents',
    'wa_ai_functions',
    'wa_ai_prompts',
    'wa_api_rules',
    'wa_batch_members',
    'wa_batches',
    'wa_campaigns',
    'wa_carts',
    'wa_channels',
    'wa_consent_log',
    'wa_conv_messages',
    'wa_conversation_owner_history',
    'wa_conversations',
    'wa_crm_session',
    'wa_crm_sync',
    'wa_fb_comment_log',
    'wa_fb_comment_rules',
    'wa_flow_arms',
    'wa_flow_sessions',
    'wa_flows',
    'wa_form_links',
    'wa_form_responses',
    'wa_grounding_audits',
    'wa_growth_tools',
    'wa_handle_entry_points',
    'wa_handle_sources',
    'wa_ig_comment_log',
    'wa_ig_comment_rules',
    'wa_ig_follow_gates',
    'wa_links',
    'wa_optouts',
    'wa_orders',
    'wa_otp_codes',
    'wa_pipeline_stages',
    'wa_portal_campaigns',
    'wa_products',
    'wa_quick_replies',
    'wa_router_events',
    'wa_rule_sends',
    'wa_scheduled_sends',
    'wa_semantic_cache',
    'wa_send_log',
    'wa_send_queue',
    'wa_sequence_enrollments',
    'wa_sequence_steps',
    'wa_sequences',
    'wa_session_refs',
    'wa_settings',
    'wa_template_meta',
    'wa_users'
  ] loop
    if to_regclass(t) is null then
      missing := missing || t;
      continue;
    end if;

    -- Row Level Security must be ON for a policy to apply. 0029 enabled it on
    -- most of these; asserted here so a table added since is not left open.
    execute format('alter table %I enable row level security', t);

    -- Replaced rather than created-if-absent, so re-running this migration
    -- repairs a policy that was edited by hand rather than silently keeping it.
    execute format('drop policy if exists tenant_isolation on %I', t);
    execute format(
      'create policy tenant_isolation on %I for all to authenticated '
      'using (tenant_id = current_tenant()) '
      'with check (tenant_id = current_tenant())', t);

    -- The insert default now comes from the request's own claim, so an insert
    -- on a tenant-claimed connection is attributed correctly without the
    -- calling code being changed at all.
    --
    -- The coalesce to the company is what keeps production working during this
    -- stage: the service role has no claim, so cron and webhook inserts would
    -- otherwise write NULL. It is a bridge and it is WRONG the moment a second
    -- tenant exists, which is why stage 3 removes it.
    execute format(
      'alter table %I alter column tenant_id set default coalesce(current_tenant(), %L::uuid)', t, company);
  end loop;

  if array_length(missing, 1) is not null then
    raise notice 'skipped % absent table(s): %', array_length(missing, 1), array_to_string(missing, ', ');
  end if;
end $$;

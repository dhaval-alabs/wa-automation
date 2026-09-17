-- 0083_tenants.sql — Mindbird, phase 0: give every row an owner.
--
-- This portal was built for one company and every table reflects that: 64
-- tables, 475 query call sites, and not one of them says which business the
-- row belongs to. Before it can serve a second company, every existing row has
-- to be attributable to the first.
--
-- This migration does that and NOTHING else. No query changes, no behaviour
-- changes, no new access paths. Afterwards the portal runs exactly as it did
-- before — the data is simply labelled.
--
-- ── Why there is a DEFAULT, and why it is temporary ──────────────────────────
--
-- Every one of the 475 call sites inserts without a tenant_id, because none of
-- them knows tenancy exists yet. A NOT NULL column with no default would break
-- all of them the instant this applied. So the column carries a default of the
-- company's own tenant: existing inserts keep working and land where they
-- always did.
--
-- That default is a bridge, not a design. Once a second tenant exists it
-- becomes a hazard in the opposite direction — a forgotten tenant_id would
-- silently file another company's data under ours instead of failing loudly.
--
--   PHASE 2 MUST: drop the default, then set NOT NULL, once every insert
--   passes a tenant explicitly. Until that is done, do not onboard a second
--   tenant.
--
-- ── Why there is no UPDATE and no index ──────────────────────────────────────
--
-- No backfill UPDATE: since PostgreSQL 11 a column added WITH a constant
-- default is a catalogue-only change, and existing rows read the default back
-- without the table being rewritten. An explicit UPDATE would force a full
-- rewrite of every table here, including wa_conv_messages and wa_send_log, to
-- write a value that is already correct.
--
-- No indexes: with one tenant, an index on tenant_id has no selectivity and the
-- planner would ignore it. The composite indexes that matter (tenant_id plus
-- whatever each table is actually queried by) belong with the second tenant,
-- when their shape is known.

create table if not exists tenants (
  id         uuid primary key default gen_random_uuid(),
  name       text not null,
  slug       text not null unique,
  status     text not null default 'active'
             check (status in ('active','trialing','suspended','cancelled')),
  created_at timestamptz not null default now()
);

comment on table tenants is
  'One row per business using Mindbird. The company''s own portal is the first.';

-- A fixed id, not a generated one: the column defaults below, the application
-- constant, and every later migration all have to name this same row, and a
-- generated id would leave them guessing.
insert into tenants (id, name, slug, status)
values ('00000000-0000-0000-0000-000000000001', 'Analytix Labs', 'alabs', 'active')
on conflict (id) do nothing;


-- ── The tenant-scoped tables ────────────────────────────────────────────────
--
-- Excluded as platform-level, deliberately:
--   wa_webhook_dedup   dedup on Meta's globally-unique message id
--   wa_login_attempts  brute-force throttling, keyed on a global email/IP
--   wa_user_2fa, wa_user_passkeys, wa_user_recovery
--                      a person's own credentials. Email is the global identity
--                      here, so these belong to the person, not to a business.
--                      Phase 2 must still check that a tenant admin can only
--                      reach credentials for emails in their own tenant — the
--                      table shape does not enforce it.
--
-- Driven by a loop rather than 59 literal ALTER statements for one reason:
-- not every migration in this repo has been applied to production, so some of
-- these tables may not exist there. A bare ALTER on a missing table aborts the
-- whole migration and leaves the schema half-changed. to_regclass lets it skip
-- what is absent and say so, and makes the whole thing safely re-runnable.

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
    execute format(
      'alter table %I add column if not exists tenant_id uuid '
      'references tenants(id) on delete cascade default %L', t, company);
  end loop;

  if array_length(missing, 1) is not null then
    raise notice 'tenant_id skipped for % absent table(s): %',
      array_length(missing, 1), array_to_string(missing, ', ');
  end if;
end $$;

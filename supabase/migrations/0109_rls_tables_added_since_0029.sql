-- Row Level Security for the tables added since 0029.
--
-- ── What 0029 did, and the gap it left ─────────────────────────────────────
--
-- 0029 enabled RLS on every application table with a loop:
--
--   execute format('alter table public.%I enable row level security;', t);
--
-- A loop covers what exists when it runs. Eighty migrations later, the tables
-- created since have RLS only where somebody remembered to say so — thirteen
-- did, these did not. Nothing announced it, because the service role has
-- BYPASSRLS and the application never noticed the difference.
--
-- ── Why it matters even though the app bypasses it ─────────────────────────
--
-- Exactly 0029's reasoning, which is worth repeating rather than assuming:
-- RLS here is deny-by-default for the anon and authenticated roles behind the
-- public PostgREST API. With RLS on and no permissive policy, a direct REST
-- call with the project's public anon key returns zero rows. With RLS OFF and
-- a grant in place, it returns the table.
--
-- Two of these hold authentication material — wa_user_passkeys and
-- wa_user_recovery — and one holds consent records that exist to be evidence.
-- Those are the wrong tables to leave as the exception.
--
-- This changes no application behaviour: every write path connects as the
-- service role. The one door where RLS is load-bearing is tenantDb(), whose
-- policies arrived in 0085.
--
-- ── Deliberately NOT here ──────────────────────────────────────────────────
--
-- wa_rate_limits. 0094 states the reasoning and it still holds: it is platform
-- infrastructure, not tenant data. A confined client would read zero hits and
-- the limiter would silently stop limiting — a security control that fails by
-- doing nothing is worse than none, because it looks present.

alter table tenants                        enable row level security;
alter table tenant_audit                   enable row level security;
alter table wa_plans                       enable row level security;

-- Authentication material.
alter table wa_user_passkeys               enable row level security;
alter table wa_user_recovery               enable row level security;

-- Tenant data and compliance evidence.
alter table wa_consent_log                 enable row level security;
alter table wa_conversation_owner_history  enable row level security;
alter table wa_pipeline_stages             enable row level security;
alter table wa_flow_arms                   enable row level security;
alter table wa_form_links                  enable row level security;
alter table wa_batches                     enable row level security;
alter table wa_ads_daily                   enable row level security;
alter table wa_fb_comment_rules            enable row level security;
alter table wa_fb_comment_log              enable row level security;

comment on table wa_rate_limits is
  'Fixed-window request counters. Platform-level: NO row level security, by design — see 0094 and 0109.';

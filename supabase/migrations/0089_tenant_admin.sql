-- 0089_tenant_admin.sql — the write half of the owner portal.
--
-- Everything tenant-related so far has been read-only: 0083 created the
-- register, 0084 gave it plans, and the board displays both. There is no way to
-- create a tenant, and no way to change one — which means onboarding a customer
-- currently requires hand-writing SQL against production, and suspending one
-- for non-payment is not possible at all.
--
-- This adds two things: somewhere to record what the owner did, and a place to
-- keep the note explaining why.

-- ── An audit trail for owner actions ─────────────────────────────────────────
--
-- The portal already logs what TEAM members do, in wa_activity_log. Nothing
-- logs what the OWNER does, and the owner's actions are the consequential ones:
-- suspending a tenant stops their scheduled sending entirely (the cron sweep
-- consults status), and changing a plan changes what they are billed.
--
-- Separate from wa_activity_log rather than folded into it, because that table
-- is tenant-scoped — an owner action ABOUT a tenant is not an action BY that
-- tenant, and writing it there would show up inside the customer's own audit
-- view as though somebody on their team had done it.
create table if not exists tenant_audit (
  id          uuid primary key default gen_random_uuid(),
  -- Nullable: some actions are platform-level and belong to no single tenant.
  tenant_id   uuid references tenants(id) on delete set null,
  actor_email text not null,
  action      text not null,
  -- What actually changed, as {field: {from, to}}. Structured rather than a
  -- sentence so "when did this tenant last change plan?" is answerable.
  detail      jsonb not null default '{}'::jsonb,
  created_at  timestamptz not null default now()
);

create index if not exists tenant_audit_tenant_idx on tenant_audit (tenant_id, created_at desc);
create index if not exists tenant_audit_at_idx     on tenant_audit (created_at desc);

comment on table tenant_audit is
  'Owner actions on tenants. Deliberately NOT wa_activity_log: that table is tenant-scoped and an owner action about a tenant is not an action by them.';

-- ── A note on the tenant ─────────────────────────────────────────────────────
--
-- Why this one is suspended, who introduced them, what was agreed on price.
-- Owner-only; a tenant never sees it.
alter table tenants add column if not exists notes text not null default '';

-- ── Close the platform tables to tenant tokens ───────────────────────────────
--
-- 0085 enabled RLS on all 59 tenant tables and left the platform tables alone,
-- which is right for service_role (it has BYPASSRLS and is what reads them) but
-- leaves them open to the `authenticated` role — the role a tenant token
-- carries. Today those tokens are minted server-side and never leave the
-- server, so nothing can use one. That is a deployment fact rather than a
-- guarantee, and the cost of not relying on it is three lines.
--
-- RLS enabled with NO policy denies every non-bypassing role outright. That is
-- the intended posture: there is no such thing as a tenant legitimately reading
-- the platform's customer list, its pricing, or the owner's audit trail.
--
-- If this is ever wrong, the symptom is loud — an owner screen goes empty —
-- rather than silent, because every one of these is read through serviceDb()
-- and a guard test keeps it that way.
do $$
declare t text;
begin
  foreach t in array array['tenants', 'wa_plans', 'tenant_audit'] loop
    if to_regclass(t) is null then
      raise notice '0089: % not present, skipping', t;
      continue;
    end if;
    execute format('alter table %I enable row level security', t);
    raise notice '0089: RLS on % — no policy, so only service_role reads it', t;
  end loop;
end $$;

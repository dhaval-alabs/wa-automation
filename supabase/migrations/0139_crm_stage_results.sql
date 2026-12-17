-- 0139_crm_stage_results.sql — broadcast results that count people moving to a
-- CRM stage (lib/crmstageresults.ts), e.g. "moved to Paid" after a campaign.
--
-- LeadSquared keeps no record of WHEN a lead changed stage, only when the lead
-- was last modified. So "who is on this stage now and was modified lately" is
-- not "who moved here lately": a bulk edit touches everyone. Instead, when a
-- business picks a stage, Mindbird first records who is ALREADY on it (this
-- table, no results counted), and from then on a person counts the first time
-- they are seen on the stage. Kept: the business, the stage, the last ten digits
-- of the number, when first seen. Nothing else from the lead.
--
-- Also lets wa_contact_events say where an event came from: 'crm' for these.
--
-- Idempotent: safe to re-run.

create table if not exists wa_crm_stage_seen (
  tenant_id  uuid not null references tenants(id) on delete cascade,
  stage      text not null check (char_length(stage) between 1 and 200),
  phone10    text not null check (phone10 ~ '^[0-9]{10}$'),
  seen_at    timestamptz not null default now(),
  primary key (tenant_id, stage, phone10)
);

create index if not exists wa_crm_stage_seen_phone_idx on wa_crm_stage_seen (tenant_id, phone10);

comment on table wa_crm_stage_seen is
  'Who was already on a watched CRM stage (last 10 digits only), so broadcast results count only people who arrive on it later.';

alter table wa_crm_stage_seen enable row level security;
drop policy if exists tenant_isolation on wa_crm_stage_seen;
create policy tenant_isolation on wa_crm_stage_seen for all to authenticated
  using (tenant_id = current_tenant())
  with check (tenant_id = current_tenant());

alter table wa_contact_events drop constraint if exists wa_contact_events_origin_check;
alter table wa_contact_events add constraint wa_contact_events_origin_check
  check (origin in ('api', 'backfill', 'crm'));

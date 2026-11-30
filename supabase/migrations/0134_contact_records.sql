-- 0134_contact_records.sql — full records from a business's other systems,
-- kept with the person (lib/contactrecords.ts, PUT /api/records).
--
-- First user: the masterclass site moves each finished round's registrations
-- here and then deletes its own copy, so this table is the only copy of them.
-- Hence:
--   • one row per record (unique per business + source + external id), so a
--     rerun replaces rather than duplicates;
--   • linked by phone, and to the contact when one exists, ON DELETE SET NULL:
--     merging duplicate contacts (store.ts) deletes the duplicate row, and that
--     must never delete the person's history;
--   • deleted with the business, and part of its data export (tenantexport.ts).
--
-- Idempotent: safe to re-run.

create table if not exists wa_contact_records (
  id              uuid primary key default gen_random_uuid(),
  tenant_id       uuid not null references tenants(id) on delete cascade,
  source          text not null check (source ~ '^[a-z0-9_]{1,40}$'),
  external_id     text not null check (char_length(external_id) between 1 and 200),
  phone           text,
  contact_id      uuid references contacts(id) on delete set null,
  round           text check (char_length(round) <= 100),
  round_label     text check (char_length(round_label) <= 100),
  occurred_at     timestamptz,
  data            jsonb not null,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  unique (tenant_id, source, external_id)
);

create index if not exists wa_contact_records_phone_idx on wa_contact_records (tenant_id, phone);
create index if not exists wa_contact_records_round_idx on wa_contact_records (tenant_id, source, round);
create index if not exists wa_contact_records_contact_idx on wa_contact_records (contact_id);

comment on table wa_contact_records is
  'Full records from a business''s other systems (e.g. sign-ups), one per record, kept with the person by phone. May be the only copy: never delete outside a business deletion or a person''s erasure.';

alter table wa_contact_records enable row level security;
drop policy if exists tenant_isolation on wa_contact_records;
create policy tenant_isolation on wa_contact_records for all to authenticated
  using (tenant_id = current_tenant())
  with check (tenant_id = current_tenant());

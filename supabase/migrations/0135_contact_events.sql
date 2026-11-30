-- 0135_contact_events.sql — what people did, as events from a business's other
-- systems (lib/contactevents.ts), so a broadcast's page can show its results:
-- how many people it reached then registered, verified, ordered.
--
-- Kept small on purpose: the business, the last ten digits of the phone, the
-- event name, when, and a short source from the event's UTM fields. Nothing else
-- from the event (no names, emails or links) is stored.
--
-- Unique per (business, phone, event, time): a rerun of a backfill adds nothing.
-- Idempotent: safe to re-run.

create table if not exists wa_contact_events (
  id           bigint generated always as identity primary key,
  tenant_id    uuid not null references tenants(id) on delete cascade,
  phone10      text not null check (phone10 ~ '^[0-9]{10}$'),
  event        text not null check (char_length(event) between 1 and 100),
  occurred_at  timestamptz not null,
  source       text check (char_length(source) <= 120),
  origin       text not null default 'api' check (origin in ('api', 'backfill')),
  created_at   timestamptz not null default now(),
  unique (tenant_id, phone10, event, occurred_at)
);

create index if not exists wa_contact_events_time_idx on wa_contact_events (tenant_id, occurred_at);

comment on table wa_contact_events is
  'Events from a business''s other systems, per person (last 10 digits), for broadcast results. No payload is kept beyond a short UTM source.';

alter table wa_contact_events enable row level security;
drop policy if exists tenant_isolation on wa_contact_events;
create policy tenant_isolation on wa_contact_events for all to authenticated
  using (tenant_id = current_tenant())
  with check (tenant_id = current_tenant());

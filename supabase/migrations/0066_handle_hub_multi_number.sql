-- ── Tracked Links — multiple numbers, each with its own sources ──────────────
-- Handle Hub used to be ONE global WhatsApp number/handle/greeting (wa_settings
-- keys handle_hub_number/handle/greeting) shared by every tracked source — you
-- couldn't run tracked links on two different WhatsApp numbers at once (e.g. a
-- PPC number and an organic number each needing their own set of sources).
-- Entry points make the number/handle/greeting a per-row thing; sources now
-- belong to ONE entry point and its link always points at that entry point's
-- number. ref_code stays globally unique — resolution is unaffected.
--
-- Additive + idempotent. Backfills the OLD single config (if one was set) into
-- one entry point and re-parents existing sources onto it, so nothing already
-- configured is lost.

create table if not exists wa_handle_entry_points (
  id         uuid primary key default gen_random_uuid(),
  label      text not null default '',              -- admin-facing name, e.g. "PPC WhatsApp (908)"
  number     text not null,                          -- digits only, with country code
  handle     text not null default '',
  greeting   text not null default 'Hi! I''d like to know more.',
  created_at timestamptz not null default now()
);

alter table wa_handle_sources add column if not exists entry_point_id uuid references wa_handle_entry_points(id) on delete cascade;

-- Backfill: migrate the old global wa_settings config into one entry point and
-- re-parent every existing source onto it.
do $$
declare
  old_number   text;
  old_handle   text;
  old_greeting text;
  new_ep_id    uuid;
begin
  select value #>> '{}' into old_number from wa_settings where key = 'handle_hub_number';
  if old_number is not null and old_number <> '' then
    select value #>> '{}' into old_handle from wa_settings where key = 'handle_hub_handle';
    select value #>> '{}' into old_greeting from wa_settings where key = 'handle_hub_greeting';
    insert into wa_handle_entry_points (label, number, handle, greeting)
    values ('Default', old_number, coalesce(old_handle, ''), coalesce(nullif(old_greeting, ''), 'Hi! I''d like to know more.'))
    returning id into new_ep_id;
    update wa_handle_sources set entry_point_id = new_ep_id where entry_point_id is null;
  end if;
end $$;

create index if not exists wa_handle_sources_entry_point on wa_handle_sources (entry_point_id);

comment on table wa_handle_entry_points is
  'One row per WhatsApp number Tracked Links can generate links for. Each source (wa_handle_sources) belongs to exactly one entry point.';

alter table wa_handle_entry_points enable row level security;

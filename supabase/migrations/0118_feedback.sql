-- How Mindbird's customers rate it (0–10), what they say, and whether they
-- agreed to be quoted or went on to leave a public review (lib/feedback.ts).
--
-- One row per answer or "not now" (score null), so asking again later adds a
-- row rather than overwriting the last one: the trend over time is the point.
--
-- Written and read only by the server (service role). The workspace policy is
-- here for parity with every other table.
--
-- Safe to re-run.

create table if not exists wa_feedback (
  id                 uuid primary key default gen_random_uuid(),
  tenant_id          uuid not null default coalesce(current_tenant(), '00000000-0000-0000-0000-000000000001'::uuid),
  email              text not null,
  score              smallint check (score between 0 and 10),
  comment            text not null default '' check (char_length(comment) <= 1000),
  quote              text not null default '' check (char_length(quote) <= 1000),
  quote_ok           boolean not null default false,
  review_clicked_at  timestamptz,
  created_at         timestamptz not null default now()
);

-- "This person's latest answer", asked on every portal load for admins.
create index if not exists wa_feedback_person_idx on wa_feedback (tenant_id, email, created_at desc);

comment on table wa_feedback is
  'Customer ratings of Mindbird itself (NPS). Score null = the person chose "not now".';

alter table wa_feedback enable row level security;
drop policy if exists tenant_isolation on wa_feedback;
create policy tenant_isolation on wa_feedback for all to authenticated
  using (tenant_id = current_tenant())
  with check (tenant_id = current_tenant());

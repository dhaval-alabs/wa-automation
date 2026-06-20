-- 0042_pipeline.sql — lightweight sales pipeline (stage-on-contact + Kanban).
-- Each contact sits in at most one stage. Stages are configurable and ordered;
-- a stage can map to a LeadSquared ProspectStage (hybrid 2-way intent) and fire
-- automation on entry (tag + sequence enrol).

create table if not exists wa_pipeline_stages (
  id                    uuid primary key default gen_random_uuid(),
  name                  text not null,
  position              int not null default 0,
  color                 text,                  -- hex accent for the column
  lsq_stage             text,                  -- maps to a LeadSquared ProspectStage
  on_enter_tag          text,                  -- auto-tag the contact on entry
  on_enter_sequence_id  uuid,                  -- auto-enrol into this sequence on entry
  is_won                boolean not null default false,
  is_lost               boolean not null default false,
  created_at            timestamptz not null default now()
);

alter table contacts add column if not exists pipeline_stage_id uuid references wa_pipeline_stages(id) on delete set null;
alter table contacts add column if not exists pipeline_updated_at timestamptz;
create index if not exists idx_contacts_pipeline_stage on contacts(pipeline_stage_id);

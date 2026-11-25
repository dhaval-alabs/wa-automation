-- 0130_campaign_creatives.sql — the right image on every WhatsApp message.
--
-- A campaign (for us: the masterclass) runs in rounds (sessions). Each round has
-- its own creatives: one image per template that has an image header, plus a
-- default for any image template without its own. The system that runs the
-- campaign sends them here once per round (PUT /api/creatives), Mindbird keeps
-- its own copy of every image, and rules and broadcasts pick the image when the
-- message is SENT:
--
--   the round's image for this template → the round's default → none
--
-- "None" for a template with an image header means the message is not sent
-- (Meta would refuse it) and the admins are told. See
-- docs/superpowers/specs/2026-11-25-campaign-creatives-design.md.
--
-- Industry-neutral on purpose: set_key and ref are whatever the caller uses
-- ('masterclass' and a session id for us).

create table if not exists wa_creative_refs (
  tenant_id       uuid not null references tenants(id) on delete cascade,
  set_key         text not null check (set_key ~ '^[a-z0-9][a-z0-9_-]{0,39}$'),
  ref             text not null check (length(ref) between 1 and 120),
  label           text,
  starts_at       timestamptz,
  -- The batches this round's broadcasts go to, so a broadcast to them gets
  -- this round's creatives: the round's own batch, and the whole campaign's
  -- batch (which follows the CURRENT round).
  batch_name      text,
  set_batch_name  text,
  is_current      boolean not null default false,
  -- The caller's version of this round's creatives (milliseconds of its save).
  -- A save carrying an older version is ignored, so two saves arriving out of
  -- order can never put the older images back.
  version         bigint not null default 0,
  updated_at      timestamptz not null default now(),
  primary key (tenant_id, set_key, ref)
);

-- At most one current round per campaign.
create unique index if not exists wa_creative_refs_one_current
  on wa_creative_refs (tenant_id, set_key) where is_current;

create table if not exists wa_creatives (
  tenant_id     uuid not null,
  set_key       text not null,
  ref           text not null,
  -- '' = the round's default image; otherwise a template name.
  template_key  text not null default '',
  image_url     text not null,      -- Mindbird's own copy, content-addressed
  sha256        text not null,
  mime          text not null check (mime in ('image/jpeg', 'image/png')),
  width         int,
  height        int,
  bytes         int not null,
  source_url    text,               -- where it was fetched from, to skip unchanged ones
  updated_at    timestamptz not null default now(),
  primary key (tenant_id, set_key, ref, template_key),
  foreign key (tenant_id, set_key, ref) references wa_creative_refs (tenant_id, set_key, ref) on delete cascade
);

alter table wa_creative_refs enable row level security;
drop policy if exists tenant_isolation on wa_creative_refs;
create policy tenant_isolation on wa_creative_refs for all to authenticated
  using (tenant_id = current_tenant()) with check (tenant_id = current_tenant());

alter table wa_creatives enable row level security;
drop policy if exists tenant_isolation on wa_creatives;
create policy tenant_isolation on wa_creatives for all to authenticated
  using (tenant_id = current_tenant()) with check (tenant_id = current_tenant());

-- ── Rules: where the header image comes from ────────────────────────────────
--
--   NULL / 'fixed'  header_image_url, as before (NULL url = no image)
--   'creative'      the campaign's creatives: creative_set, round from the
--                   event field creative_ref_field (default mc_session_id)
alter table wa_api_rules add column if not exists header_image_mode text
  check (header_image_mode is null or header_image_mode in ('fixed', 'creative'));
alter table wa_api_rules add column if not exists creative_set text;
alter table wa_api_rules add column if not exists creative_ref_field text;

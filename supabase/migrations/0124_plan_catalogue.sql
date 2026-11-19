-- The final plan catalogue (decided 19 Nov 2026), storage limits, and add-ons.
--
-- Plans: Inbox, Growth, Scale, Enterprise. Prices are in paise. Two prices per
-- plan: the monthly-billing price (base_price_paise, what the owner board's
-- monthly charge already uses) and the per-month price when billed yearly.
--
-- No message cap. Mindbird is a Meta Tech Provider: each business pays Meta
-- for its own messages, and AI runs on the business's own key, so there is
-- nothing per message for us to limit or charge. max_messages_month is set to
-- NULL (unlimited) on every plan and is no longer a limit.
--
-- Storage: every plan keeps files 12 months; message text is kept forever
-- (older messages move to the archive, free). Beyond that is paid:
--   storage packs (more GB) and Extended history (files and fast search kept
--   24 months instead of 12).
--
-- NULL in a limit column means unlimited / set per business (Enterprise), never
-- a sentinel. See 0084 for why.
--
-- No business was on a plan when this was written (all tenants.plan NULL), so
-- the old 'starter' tier is retired, not migrated. It stays as a row (inactive)
-- because tenants.plan references wa_plans(tier).
--
-- Safe to re-run.

alter table wa_plans
  add column if not exists yearly_price_per_month_paise bigint,
  add column if not exists price_per_number_paise       bigint,
  add column if not exists storage_gb                   int  check (storage_gb is null or storage_gb >= 0),
  add column if not exists max_photo_mb                 int  check (max_photo_mb is null or max_photo_mb > 0),
  add column if not exists max_file_mb                  int  check (max_file_mb is null or max_file_mb > 0),
  add column if not exists file_retention_months        int  check (file_retention_months is null or file_retention_months > 0),
  add column if not exists fast_search_months           int  check (fast_search_months is null or fast_search_months > 0),
  add column if not exists voice_retention_days         int  check (voice_retention_days is null or voice_retention_days > 0),
  add column if not exists aed_price_monthly_fils       bigint;

comment on column wa_plans.max_messages_month is
  'Not a limit any more (Tech Provider: businesses pay Meta directly). Kept NULL on every plan.';
comment on column wa_plans.yearly_price_per_month_paise is 'Per-month price when billed yearly, in paise.';
comment on column wa_plans.storage_gb is 'File storage included, GB. NULL = set per business (Enterprise).';
comment on column wa_plans.max_photo_mb is 'Largest photo a team member can upload in the portal. Customer files are never refused.';
comment on column wa_plans.max_file_mb is 'Largest document or video a team member can upload in the portal.';
comment on column wa_plans.file_retention_months is 'Files older than this are removed (the message stays). NULL = never.';
comment on column wa_plans.fast_search_months is 'Messages younger than this stay in the live database; older ones move to the archive. NULL = never archived.';
comment on column wa_plans.voice_retention_days is 'Voice note audio kept this long; the transcript stays forever.';

insert into wa_plans (tier, name, base_price_paise, yearly_price_per_month_paise, aed_price_monthly_fils,
                      included_seats, price_per_seat_paise, max_numbers, price_per_number_paise, max_messages_month,
                      storage_gb, max_photo_mb, max_file_mb, file_retention_months, fast_search_months, voice_retention_days,
                      features, active, sort) values
  ('inbox',      'Inbox',      124900,  99900, null,  6, 29900, 1,  99900, null,   5, 5,    5, 12, 12, 90,
   array['inbox','broadcasts','flows','ai','channels4'],                                   true, 1),
  ('growth',     'Growth',     299900, 239900, null, 10, 34900, 2,  99900, null,  25, 5,   16, 12, 12, 90,
   array['inbox','broadcasts','flows','ai','channels4','drips','crm','api'],               true, 2),
  ('scale',      'Scale',      799900, 639900, null, 25, 44900, 5, 149900, null, 100, 5,   25, 12, 12, 365,
   array['inbox','broadcasts','flows','ai','channels4','drips','crm','api','teams'],       true, 3),
  ('enterprise', 'Enterprise', 2000000,  null, null, 25,  null, null,   null, null, null, 5, null, 12, 12, null,
   array['inbox','broadcasts','flows','ai','channels4','drips','crm','api','teams','sla'], true, 4)
on conflict (tier) do update set
  name = excluded.name, base_price_paise = excluded.base_price_paise,
  yearly_price_per_month_paise = excluded.yearly_price_per_month_paise,
  included_seats = excluded.included_seats, price_per_seat_paise = excluded.price_per_seat_paise,
  max_numbers = excluded.max_numbers, price_per_number_paise = excluded.price_per_number_paise,
  max_messages_month = null,
  storage_gb = excluded.storage_gb, max_photo_mb = excluded.max_photo_mb, max_file_mb = excluded.max_file_mb,
  file_retention_months = excluded.file_retention_months, fast_search_months = excluded.fast_search_months,
  voice_retention_days = excluded.voice_retention_days,
  features = excluded.features, active = true, sort = excluded.sort;

-- Enterprise: the 20,000 is the "from" price; the real price is quoted per business.
comment on table wa_plans is
  'Plan catalogue. Enterprise prices and NULL limits are starting points; a business''s own overrides live in tenants.limits_override.';

update wa_plans set active = false, max_messages_month = null where tier = 'starter';

-- Per-business overrides for Enterprise deals: any key here wins over the plan.
-- Keys: storage_gb, max_photo_mb, max_file_mb, file_retention_months,
-- fast_search_months, voice_retention_days. Set by the owner board only.
alter table tenants add column if not exists limits_override jsonb not null default '{}'::jsonb;

-- ── Add-ons ─────────────────────────────────────────────────────────────────

create table if not exists wa_addons (
  code                   text primary key,
  name                   text not null,
  kind                   text not null check (kind in ('storage', 'history')),
  storage_gb             int  check (storage_gb is null or storage_gb > 0),       -- storage packs
  history_months         int  check (history_months is null or history_months > 0), -- extended history: months added
  plan_tier              text references wa_plans(tier),                          -- NULL = any plan
  price_monthly_paise    bigint,                                                  -- NULL = quoted (Enterprise)
  aed_price_monthly_fils bigint,
  active                 boolean not null default true,
  sort                   int not null default 0
);

comment on table wa_addons is
  'Paid add-ons. Cost basis (19 Nov 2026): about Rs 2 per GB-month on Cloudflare R2 plus a Backblaze B2 copy.';

insert into wa_addons (code, name, kind, storage_gb, history_months, plan_tier, price_monthly_paise, aed_price_monthly_fils, sort) values
  ('storage_25',         'Extra storage, 25 GB',             'storage', 25,  null, null,         24900, 2500,  1),
  ('storage_100',        'Extra storage, 100 GB',            'storage', 100, null, null,         79900, 7900,  2),
  ('storage_500',        'Extra storage, 500 GB',            'storage', 500, null, null,        299900, 29900, 3),
  ('history_inbox',      'Extended history (+12 months)',    'history', null, 12, 'inbox',       14900, 1500, 10),
  ('history_growth',     'Extended history (+12 months)',    'history', null, 12, 'growth',      29900, 2900, 11),
  ('history_scale',      'Extended history (+12 months)',    'history', null, 12, 'scale',       59900, 5900, 12),
  ('history_enterprise', 'Extended history (+12 months)',    'history', null, 12, 'enterprise', 199900, null, 13)
on conflict (code) do update set
  name = excluded.name, kind = excluded.kind, storage_gb = excluded.storage_gb, history_months = excluded.history_months,
  plan_tier = excluded.plan_tier, price_monthly_paise = excluded.price_monthly_paise,
  aed_price_monthly_fils = excluded.aed_price_monthly_fils, sort = excluded.sort;

-- Which business has which add-on. Granted by the owner board (billing), never by
-- the business itself, so only the service role writes here.
create table if not exists wa_tenant_addons (
  id          uuid primary key default gen_random_uuid(),
  tenant_id   uuid not null references tenants(id) on delete cascade,
  addon_code  text not null references wa_addons(code),
  quantity    int  not null default 1 check (quantity between 1 and 100),
  starts_at   timestamptz not null default now(),
  ends_at     timestamptz,                       -- NULL = until cancelled
  created_at  timestamptz not null default now()
);
create index if not exists wa_tenant_addons_tenant_idx on wa_tenant_addons (tenant_id);

alter table wa_tenant_addons enable row level security;
drop policy if exists tenant_read_own on wa_tenant_addons;
create policy tenant_read_own on wa_tenant_addons for select to authenticated
  using (tenant_id = current_tenant());

-- ── Storage used by one business (the storage meter and the upload check) ────

create or replace function media_usage_bytes(p_tenant uuid) returns bigint
language sql stable as $$
  select coalesce(sum(bytes), 0)::bigint from wa_media_files where tenant_id = p_tenant
$$;
revoke all on function media_usage_bytes(uuid) from public, anon, authenticated;
grant execute on function media_usage_bytes(uuid) to service_role;

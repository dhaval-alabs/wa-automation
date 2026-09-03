-- Ads archive (0077).
--
-- Meta is not a permanent record of your own advertising, and three separate
-- things make ad data disappear from the portal:
--
--   1. A hard 37-month cliff. Ask for a time range starting earlier and Meta
--      answers with error #3018 and NO data — not a truncated window, nothing.
--      This account currently has 36 months of history (~₹21.4L of spend); the
--      oldest month starts falling off next month, permanently.
--   2. Archiving. Meta auto-archives long-idle campaigns, and act_<id>/campaigns
--      omits ARCHIVED by default — so the row silently leaves the list while
--      Meta still holds the numbers.
--   3. Deletion. A campaign deleted in Ads Manager is gone from the edge, and
--      with it any way for the portal to name what the spend belonged to.
--
-- So the portal keeps its own copy at DAILY grain. Daily is the grain that
-- matters: any window (today, 7d, 30d, a quarter, a financial year) can be
-- rebuilt from days, and re-capturing a day is an upsert rather than an append,
-- which is what makes the snapshot safe to run every few hours.
--
-- `actions` is stored RAW rather than as a computed "results" number, because
-- which action counts as the result is a mapping that changes (pickResult in
-- ads.ts has already been corrected once, when lead-form campaigns reported
-- "0 chats"). Storing the raw array means a better mapping improves the whole
-- archive retroactively instead of only new rows.
--
-- ctr and cpc are deliberately NOT stored: they are ratios, and a window's ctr
-- is not the average of its days' ctrs. They are derived on read from the
-- summed clicks / impressions / spend.

create table if not exists wa_ads_daily (
  id            uuid primary key default gen_random_uuid(),
  account_id    text not null,
  level         text not null check (level in ('campaign', 'adset', 'ad')),
  entity_id     text not null,
  day           date not null,

  -- Denormalised on purpose: a deleted campaign must still be able to say what
  -- it was called. A name kept only in a parent table would go with it.
  name          text,
  objective     text,
  status        text,
  campaign_id   text,
  adset_id      text,
  currency      text,

  spend         numeric(14,2) not null default 0,
  impressions   bigint        not null default 0,
  clicks        bigint        not null default 0,
  reach         bigint,
  actions       jsonb         not null default '[]'::jsonb,

  captured_at   timestamptz   not null default now(),

  -- One row per entity per day. Re-capturing a day (Meta restates attribution
  -- for up to 28 days after the fact) overwrites rather than duplicates.
  unique (level, entity_id, day)
);

create index if not exists idx_ads_daily_account_day on wa_ads_daily (account_id, level, day desc);
create index if not exists idx_ads_daily_campaign    on wa_ads_daily (campaign_id, day desc) where campaign_id is not null;
create index if not exists idx_ads_daily_entity      on wa_ads_daily (level, entity_id, day desc);

comment on table wa_ads_daily is
  'Local daily copy of Meta ad insights, so the portal keeps its own history past Meta''s 37-month cliff and past archived/deleted campaigns. Upserted on (level, entity_id, day).';

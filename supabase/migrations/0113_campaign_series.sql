-- A series: broadcasts that belong together and show in History as one entry.
--
-- The fee-reminder sheet sends a small broadcast every time students are added
-- or changed, and each one was its own row in History, burying every other
-- campaign. Runs that share a series key are folded into one History row whose
-- numbers are the sum of its runs (src/lib/series.ts).
--
-- Each run stays its own campaign: the send queue's unique (campaign_id, phone)
-- is what stops duplicate sends, and a student's second reminder must not
-- collide with their first.
--
-- null = an ordinary broadcast, which is every campaign before this column and
-- every one that does not ask for a series. Safe to re-run.
alter table wa_campaigns add column if not exists series text;

comment on column wa_campaigns.series is
  'Groups runs of one recurring sender (e.g. fee-reminders) into a single History entry. null = an ordinary broadcast.';

create index if not exists wc_series_idx on wa_campaigns (series, created_at desc) where series is not null;

-- The sheet's runs from before this column existed carry their series only in
-- their name ("Fee reminders · 27 Oct 2026, 12:48 PM").
update wa_campaigns set series = 'fee-reminders'
 where series is null and name like 'Fee reminders · %';

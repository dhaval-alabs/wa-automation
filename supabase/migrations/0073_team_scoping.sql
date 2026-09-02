-- 0073_team_scoping.sql — bifurcate the inbox by team.
--
-- The business runs leads through three phases on DIFFERENT numbers:
--   marketing  cold DM / PPC / organic — AI qualifies and collects details
--   sales      the coex counsellor numbers — converts the lead
--   ops        post-conversion servicing
--   api        outbound-only numbers with no human inbox
--
-- Until now every phase landed in one undifferentiated Live Chat. `team` on
-- wa_channels says which phase a NUMBER belongs to; `team` on wa_users says
-- which phase a PERSON works. A member sees only their team's numbers.
--
-- Deliberately nullable on both tables. A NULL channel team means "not yet
-- assigned" and stays visible to everyone, and a NULL user team means "sees
-- every number" — so applying this migration cannot silently blank an existing
-- member's inbox. The Team settings screen flags unassigned members in amber.

alter table wa_channels add column if not exists team text;
alter table wa_channels drop constraint if exists wa_channels_team_check;
alter table wa_channels add constraint wa_channels_team_check
  check (team is null or team in ('marketing', 'sales', 'ops', 'api'));

alter table wa_users add column if not exists team text;
alter table wa_users drop constraint if exists wa_users_team_check;
alter table wa_users add constraint wa_users_team_check
  check (team is null or team in ('marketing', 'sales', 'ops', 'api'));

create index if not exists idx_wa_channels_team on wa_channels(team);

-- The inbox now filters by channel_id AND orders by last_inbound_at. Without a
-- composite index that is a full scan of wa_conversations (1,000+ rows and
-- growing) on every Live Chat poll.
create index if not exists idx_conv_channel_last_inbound
  on wa_conversations(channel_id, last_inbound_at desc nulls last);

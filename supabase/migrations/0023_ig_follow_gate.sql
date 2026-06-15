-- 0023_ig_follow_gate.sql — "follow to unlock" gating for comment-to-DM rules.
-- When a rule requires a follow, the commenter gets a "please follow" message
-- with a Visit-profile + "I've followed" button; the reward link is held until
-- they follow (verified via is_user_follow_business) and confirm.

alter table wa_ig_comment_rules add column if not exists require_follow boolean not null default false;
alter table wa_ig_comment_rules add column if not exists follow_prompt text;

-- Pending follow gates: which reward (rule) a user must follow to unlock. One
-- open gate per user; re-commenting overwrites it.
create table if not exists wa_ig_follow_gates (
  igsid       text primary key,
  rule_id     uuid not null,
  channel_id  uuid,
  created_at  timestamptz not null default now()
);

-- 0022_ig_comment_rules.sql — ManyChat-style comment automation.
-- Multiple rules, each optionally targeting a specific post, with a keyword
-- gate and a DM payload (text + optional link button) + optional public reply.

create table if not exists wa_ig_comment_rules (
  id              uuid primary key default gen_random_uuid(),
  channel_id      uuid references wa_channels(id) on delete cascade,
  name            text not null default '',
  enabled         boolean not null default true,
  post_id         text,           -- IG media id; null = applies to ALL posts
  post_caption    text,           -- cached for display in the rule list
  post_permalink  text,
  post_thumbnail  text,
  keyword         text,           -- null/'' = match any comment
  dm_message      text not null,
  button_label    text,
  button_url      text,
  public_reply    text,           -- optional public "check your DMs" reply
  match_count     int not null default 0,
  created_at      timestamptz not null default now()
);

create index if not exists idx_ig_comment_rules_post on wa_ig_comment_rules(post_id);

-- Idempotency: one DM per comment even if Meta redelivers the webhook.
create table if not exists wa_ig_comment_log (
  comment_id  text primary key,
  rule_id     uuid,
  created_at  timestamptz not null default now()
);

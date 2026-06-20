-- 0041_fb_comment_rules.sql — Facebook comment-to-DM automation (ManyChat-style).
-- Mirrors 0022 (Instagram). Each rule optionally targets a specific Page post,
-- gates by a keyword, and sends ONE private reply (DM) with an optional link
-- button + an optional public reply. No follow-gate: Facebook Pages have no
-- equivalent of Instagram's is_user_follow_business comment flow.

create table if not exists wa_fb_comment_rules (
  id              uuid primary key default gen_random_uuid(),
  channel_id      uuid references wa_channels(id) on delete cascade,
  name            text not null default '',
  enabled         boolean not null default true,
  post_id         text,           -- Page post id ({pageId}_{postId}); null = ALL posts
  post_caption    text,           -- cached for display in the rule list
  post_permalink  text,
  post_thumbnail  text,
  keyword         text,           -- null/'' = match any comment
  dm_message      text not null,
  button_label    text,
  button_url      text,
  public_reply    text,           -- optional public "check your messages" reply
  match_count     int not null default 0,
  created_at      timestamptz not null default now()
);

create index if not exists idx_fb_comment_rules_post on wa_fb_comment_rules(post_id);

-- Idempotency: one DM per comment even if Meta redelivers the webhook.
create table if not exists wa_fb_comment_log (
  comment_id  text primary key,
  rule_id     uuid,
  created_at  timestamptz not null default now()
);

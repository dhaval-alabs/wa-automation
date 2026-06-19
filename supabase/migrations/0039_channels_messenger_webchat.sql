-- Facebook Messenger + Website web-chat as first-class channels.
--
-- Two new channel kinds and matching conversation platforms:
--   • messenger — Facebook Page DMs (Meta Graph API, page-scoped PSIDs)
--   • webchat   — website live-chat widget (our own channel, visitor UUIDs)
--
-- Both 0019 check constraints (kind / platform) only allowed whatsapp+instagram,
-- so they must be widened or inserts of the new kinds fail. Additive + idempotent.

-- 1) Allow the new channel kinds.
alter table wa_channels drop constraint if exists wa_channels_kind_check;
alter table wa_channels add constraint wa_channels_kind_check
  check (kind in ('whatsapp', 'instagram', 'messenger', 'webchat'));

-- 2) Allow the new conversation platforms.
alter table wa_conversations drop constraint if exists wa_conversations_platform_check;
alter table wa_conversations add constraint wa_conversations_platform_check
  check (platform in ('whatsapp', 'instagram', 'messenger', 'webchat'));

-- 3) Web-chat widget columns.
--    • site_key        — public key embedded in the loader script; routes inbound.
--    • allowed_origins — CORS allowlist (empty array = allow any origin).
alter table wa_channels add column if not exists site_key text;
alter table wa_channels add column if not exists allowed_origins text[] not null default '{}';

-- Fast, unique public lookup by site key.
create unique index if not exists wa_channels_site_key_uq on wa_channels (site_key) where site_key is not null;

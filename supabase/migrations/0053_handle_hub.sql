-- ── Handle Hub — tracked WhatsApp entry points ─────────────────────────────
-- One branded entry point (the number today, a @handle later) surfaced everywhere
-- (QR, link-in-bio, ad, email footer) as per-source TRACKED links. Each source
-- carries a short ref code embedded in the click-to-chat prefilled text; the
-- inbound webhook reads it, so every conversation's origin is attributed.
--
-- Additive + idempotent. Config (number / handle / greeting) lives in wa_settings.

create table if not exists wa_handle_sources (
  id            uuid primary key default gen_random_uuid(),
  label         text not null,
  ref_code      text not null,
  kind          text not null default 'link',
  touches       int  not null default 0,
  last_touch_at timestamptz,
  created_at    timestamptz not null default now()
);

create unique index if not exists wa_handle_sources_ref_idx on wa_handle_sources (ref_code);
create index if not exists wa_handle_sources_created_idx on wa_handle_sources (created_at desc);

alter table wa_handle_sources enable row level security;

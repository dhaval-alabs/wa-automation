-- 0091_handle_source_short_link.sql — a short public URL for every tracked link.
--
-- A tracked link is 532 characters, and roughly 440 of them are invisible:
--
--   https://wa.me/919266090124?text=Hi%2C%20I%20want%20to%20Know%20about
--   %20AnalytixLabs%20courses%E2%80%8D%E2%80%8D%E2%80%8D%E2%80%8B%E2%80%8C…
--
-- The greeting is 45 characters. The rest is the invisible ref code from 0053,
-- which is 49 zero-width characters, and every one of them percent-encodes to
-- NINE bytes (%E2%80%8B). So the attribution that makes the link worth having
-- is also what makes it unusable in an Instagram bio, a printed poster, an SMS
-- or a WhatsApp forward — the places these links are actually for.
--
-- Shortening the PAYLOAD is not an option: the encoding is what the inbound
-- webhook decodes, and changing it would strand every link already handed out.
-- So the payload stays exactly as it is and the URL gets a front door:
-- /s/<slug> resolves the source and 302s to the full wa.me link, invisible
-- characters and all. The customer's WhatsApp still opens with the prefilled,
-- attributed message; attribution is untouched end to end.
--
-- WHY THE SLUG IS GLOBALLY UNIQUE, on a tenant-scoped table.
--
-- Same reason as wa_channels(site_key) and wa_handle_sources(ref_code), which
-- 0087 kept global on purpose: /s/<slug> arrives with no session and no tenant.
-- The slug IS how an anonymous request is resolved to a business. Two tenants
-- holding the same slug would make that URL ambiguous, and it would route
-- somebody to the wrong company's WhatsApp number. Global uniqueness is the
-- security property here, not a leftover from the single-tenant era. The guard
-- test in unique-keys-tenant-scoped.test.ts records this alongside the others.

alter table wa_handle_sources add column if not exists short_slug text;

-- Clicks are counted SEPARATELY from touches.
--
-- `touches` (0053) is incremented by the inbound webhook when a message
-- carrying this ref code actually arrives — it means "conversations started",
-- and the portal renders it as "N chats". A click on a short link is a
-- different event: somebody opened WhatsApp. Most will send the message, some
-- will not. Folding clicks into `touches` would inflate the only number that
-- currently means a real conversation, so they get their own column — and the
-- two together are the funnel (clicks → chats) rather than one muddied metric.
alter table wa_handle_sources add column if not exists short_clicks int not null default 0;
alter table wa_handle_sources add column if not exists short_last_click_at timestamptz;

create unique index if not exists wa_handle_sources_short_slug_idx
  on wa_handle_sources (short_slug) where short_slug is not null;

comment on column wa_handle_sources.short_slug is
  'Public /s/<slug> short form of this source''s tracked link. Globally unique: the slug is what resolves an anonymous request to a tenant.';
comment on column wa_handle_sources.short_clicks is
  'Short-link opens. Deliberately NOT touches, which counts conversations actually started.';

-- Backfill, so every source that already exists has a short link the moment
-- this lands rather than only the ones created afterwards.
--
-- The alphabet drops 0/O/o, 1/l/I — these end up on printed posters and read
-- aloud over the phone, and a slug nobody can transcribe is not short, it is
-- broken. 31^5 = 28.6M, and the unique index is what actually decides: a
-- collision raises, is caught, and the row tries again.
do $$
declare
  alphabet constant text := '23456789abcdefghjkmnpqrstuvwxyz';
  r         record;
  candidate text;
  placed    boolean;
begin
  for r in select id from wa_handle_sources where short_slug is null loop
    placed := false;
    for attempt in 1..25 loop
      candidate := '';
      for i in 1..5 loop
        candidate := candidate || substr(alphabet, 1 + floor(random() * length(alphabet))::int, 1);
      end loop;
      begin
        update wa_handle_sources set short_slug = candidate where id = r.id;
        placed := true;
        exit;
      exception when unique_violation then
        null;   -- taken; draw again
      end;
    end loop;
    if not placed then
      raise exception 'could not allocate a unique short_slug for wa_handle_sources.% after 25 attempts', r.id;
    end if;
  end loop;
end $$;

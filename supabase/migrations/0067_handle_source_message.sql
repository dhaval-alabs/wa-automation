-- ── Tracked Links — per-source starter message ───────────────────────────────
-- A source's prefilled text came from its entry point's shared greeting, so
-- every source on one number said the same thing. That breaks the Google Ads
-- "Message asset" case: Google takes a phone number plus a STARTER MESSAGE and
-- opens WhatsApp with it prefilled — no URL anywhere, so the only place a
-- tracking code can ride is inside that message. Each campaign's asset needs
-- its own wording (and its own invisible ref code), on the same number.
--
-- NULL/empty keeps the existing behaviour (fall back to the entry point's
-- greeting), so nothing already configured changes.
--
-- Additive + idempotent.

alter table wa_handle_sources add column if not exists message text;

comment on column wa_handle_sources.message is
  'Optional per-source prefilled text. Falls back to the entry point greeting when null/empty. Used verbatim as the Google Ads Message-asset starter message, with the invisible ref code appended.';

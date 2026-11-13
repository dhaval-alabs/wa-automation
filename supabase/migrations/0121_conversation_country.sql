-- The country a web-chat visitor is writing from (lib/country.ts).
--
-- WhatsApp chats get their country from the phone number. A website visitor
-- has no number until they share one, so the widget stores the country of
-- their connection (Vercel's x-vercel-ip-country) when the chat starts, and
-- Live Chat shows its flag. Two letters, e.g. "US". Null = not known.
--
-- Safe to re-run. Until it is applied the portal simply shows no flag for
-- web-chat visitors without a number; nothing else changes.

alter table wa_conversations add column if not exists country text;

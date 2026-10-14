-- Where the lead actually came from (0108).
--
-- 0078 gave a visitor's session a row so a GCLID could ride into WhatsApp.
-- That answers one question — "which Google click?" — and it only answers it
-- for Google paid traffic, because createSessionRef refused to mint a row
-- without a gclid or an sclx_id.
--
-- Everything else arrived anonymous. A visitor from a Facebook post, an
-- organic search, a newsletter or a partner link carries UTM parameters and
-- no click id, so no row was created and nothing about their origin survived
-- the hop into WhatsApp. Measured 14 Oct: of 600 LeadSquared leads marked
-- PPC-whatsapp, 47 carried a gclid and 17 carried a campaign label. The rest
-- were "arrived on the paid number", which is the channel's own default and
-- not evidence of anything.
--
-- These six columns are what the ad platforms already put in the URL. Holding
-- them here means the answer to "organic, paid, Google, Facebook?" travels
-- with the visitor instead of being thrown away at the door.
--
-- All nullable and all text: a UTM is whatever the marketer typed, these
-- arrive on a public URL, and a value we cannot parse is still worth keeping
-- verbatim. Bounded in the application, not here, so an over-long value costs
-- a truncated string rather than a rejected insert and a lost visitor.
alter table wa_session_refs
  add column if not exists utm_source   text,
  add column if not exists utm_medium   text,
  add column if not exists utm_campaign text,
  add column if not exists utm_term     text,
  add column if not exists utm_content  text,
  add column if not exists fbclid       text;

-- Reporting reads "how did last month's leads arrive?", which is a scan over
-- source and medium within a date range.
create index if not exists wa_session_refs_utm_idx
  on wa_session_refs (utm_source, utm_medium)
  where utm_source is not null;

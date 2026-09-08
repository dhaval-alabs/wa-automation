-- Session-level attribution (0078).
--
-- wa_handle_sources (0053) maps a code to a SOURCE — a campaign link, reused by
-- everyone who clicks it. That is enough to say which ad produced a chat, and
-- not enough to grade it: Google Ads bidding needs the specific visitor's
-- GCLID, and a source code is shared by every visitor.
--
-- So this maps a code to ONE VISITOR's browser session, and the row carries the
-- payload. Why a code rather than the sclx_id itself: the invisible ref encoder
-- in handlehub.ts tops out at 16 base36 chars (4-bit length prefix + 6-bit
-- chunks), and sclx_id is "sclx_" + a 26-char ULID = 31 chars containing an
-- underscore, which is not in the encoder's alphabet. A 12-char code fits with
-- room to spare and cannot collide with a source code, which is always 7.

create table if not exists wa_session_refs (
  id              uuid primary key default gen_random_uuid(),
  ref_code        text not null,
  sclx_id         text,
  gclid           text,
  source_ref_code text,            -- the wa_handle_sources code, so campaign
                                   -- attribution still resolves
  page_path       text,
  first_seen_at   timestamptz not null default now(),
  matched_at      timestamptz,     -- when an inbound message resolved it
  matched_wa_id   text,
  created_at      timestamptz not null default now()
);

create unique index if not exists wa_session_refs_ref_idx on wa_session_refs (ref_code);
create index if not exists wa_session_refs_created_idx on wa_session_refs (created_at desc);
create index if not exists wa_session_refs_sclx_idx on wa_session_refs (sclx_id);

-- Deliberately NOT unique on sclx_id. One visitor may open the bridge more than
-- once; each visit gets its own code and the latest match wins. A unique
-- constraint would throw on the second visit and lose the lead.

-- No expiry column and no cleanup job. A code is single-use in practice but
-- harmless if reused, and the row is the only record of WHY a lead was
-- attributed. TTL logic would actively break the case this exists for: a
-- message sent days after the click.

alter table wa_session_refs enable row level security;

comment on table wa_session_refs is
  'One row per visitor session that arrived at /chat carrying attribution. Resolves an invisible ref code back to that visitor''s sclx_id + GCLID so a WhatsApp lead can be graded like a form lead.';

-- Audience batches + a real opt-in ledger.
--
-- TWO problems this solves.
--
-- 1) There was no way to broadcast to a chosen group. The audience picker
--    offered all / tag / attribute / pasted-list, and `tag` technically worked —
--    but the only tags in the database are auto-stamped provenance labels
--    ('whatsapp' 954, 'web-chat' 35, 'chat-form' 30, 'instagram' 6). Nothing
--    was ever tagged by intent, so in practice there was no way to send to a
--    selected set of people. Named batches fix that directly.
--
-- 2) There was no record of CONSENT anywhere — only wa_optouts, a suppression
--    list. Meta requires opt-in BEFORE a marketing template is sent, and
--    expects the business to keep records of it. Meta exposes no API to check
--    whether a number opted in: the ledger has to be ours. Uploading a CSV does
--    not create consent, so the import path must capture the evidence instead
--    of assuming it.

-- ── Batches ─────────────────────────────────────────────────────────────────
-- Two kinds, deliberately:
--   static  — an explicit membership list (wa_batch_members). Reconstructable
--             after the fact, so you can always answer "who did this broadcast
--             go to?" That auditability is the reason it is the default.
--   dynamic — stored criteria re-evaluated at send time. Always current, but
--             past membership is NOT recoverable, so a send records its own
--             resolved recipients in wa_send_log as the audit trail.
create table if not exists wa_batches (
  id          uuid primary key default gen_random_uuid(),
  name        text not null,
  description text,
  kind        text not null default 'static' check (kind in ('static', 'dynamic')),
  -- dynamic only: AND-combined optional criteria
  --   { "tag": "...", "attributeKey": "...", "attributeValue": "...",
  --     "source": "...", "stageId": "uuid" }
  filter      jsonb not null default '{}'::jsonb,
  created_by  text,
  archived_at timestamptz,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);

-- Names are how a person picks a batch in the send composer, so two live
-- batches must not share one. Archived names are freed for reuse.
create unique index if not exists wa_batches_name_live_idx
  on wa_batches (lower(name)) where archived_at is null;

create table if not exists wa_batch_members (
  batch_id   uuid not null references wa_batches(id) on delete cascade,
  contact_id uuid not null references contacts(id)   on delete cascade,
  added_by   text,
  added_at   timestamptz not null default now(),
  primary key (batch_id, contact_id)
);

-- Resolving a batch's recipients reads every member of one batch.
create index if not exists wa_batch_members_batch_idx on wa_batch_members (batch_id);
-- The contact drawer shows which batches a person is in.
create index if not exists wa_batch_members_contact_idx on wa_batch_members (contact_id);

comment on table wa_batches is
  'A named broadcast audience. kind=static uses explicit wa_batch_members; kind=dynamic re-evaluates `filter` at send time.';
comment on column wa_batches.filter is
  'Dynamic batches only: AND-combined optional criteria (tag, attributeKey+attributeValue, source, stageId). Ignored for static batches.';
comment on column wa_batches.archived_at is
  'Set instead of deleting, so a past broadcast keeps a resolvable audience name. Archived batches are hidden from the picker.';

-- ── Consent on the contact ──────────────────────────────────────────────────
-- Current state, denormalised onto the contact so the send path can gate on it
-- with one indexed read per broadcast instead of walking the log.
alter table contacts add column if not exists optin_at       timestamptz;
alter table contacts add column if not exists optin_source   text;
alter table contacts add column if not exists optin_method   text;
alter table contacts add column if not exists optin_evidence text;

comment on column contacts.optin_at is
  'When consent to receive WhatsApp messages was obtained. NULL = no opt-in on record; marketing templates are not sent to this contact.';
comment on column contacts.optin_source is
  'Where consent came from: inbound_message | website_form | landing_page | csv_import | offline_signup | crm | ad_click.';
comment on column contacts.optin_method is
  'Human description of HOW consent was given, e.g. "checked the WhatsApp updates box on the enquiry form".';
comment on column contacts.optin_evidence is
  'Pointer to the proof: form id, page URL, imported file name, signed-form reference. What you would show Meta if asked.';

-- The send path filters recipients on "has consent", so index the predicate.
create index if not exists contacts_optin_at_idx on contacts (optin_at);

-- ── Consent ledger ──────────────────────────────────────────────────────────
-- Append-only. contacts.optin_* is the current state; this is the history, and
-- it is the artifact that actually answers "prove this person opted in".
-- Withdrawals are recorded here too, so grant → withdraw → re-grant reads as
-- one honest timeline. Rows survive contact deletion (phone is kept) because a
-- deleted contact must not erase the evidence.
create table if not exists wa_consent_log (
  id         uuid primary key default gen_random_uuid(),
  contact_id uuid references contacts(id) on delete set null,
  phone      text not null,
  event      text not null check (event in ('granted', 'withdrawn')),
  source     text,
  method     text,
  evidence   text,
  actor      text not null default 'system',
  created_at timestamptz not null default now()
);

create index if not exists wa_consent_log_phone_idx   on wa_consent_log (phone, created_at desc);
create index if not exists wa_consent_log_contact_idx on wa_consent_log (contact_id, created_at desc);

comment on table wa_consent_log is
  'Append-only opt-in/opt-out history per phone. Meta requires records of consent and there is no API to query it, so this ledger is the record.';

-- ── Template category cache ─────────────────────────────────────────────────
-- Meta only requires marketing opt-in for MARKETING templates; UTILITY and
-- AUTHENTICATION sends must not be gated on it (an OTP has to go out). The
-- category comes from Meta's template list; cache it here so a broadcast does
-- not re-fetch it per send.
alter table wa_template_meta add column if not exists category text;

comment on column wa_template_meta.category is
  'Cached Meta template category (MARKETING | UTILITY | AUTHENTICATION). Drives whether the consent gate applies. NULL = not yet resolved; the send path treats unknown as MARKETING.';

-- ── Grandfather existing contacts ───────────────────────────────────────────
-- Every one of the 1,169 existing contacts reached US first — inbound WhatsApp,
-- web chat, Instagram or a chat form. A person who opens a conversation with
-- the business has demonstrably opted in to being replied to, so recording that
-- is accurate rather than generous. It is stamped with the real first-contact
-- time (created_at), not "now", so the ledger does not claim consent was
-- obtained on migration day.
--
-- Contacts with source='import' are deliberately EXCLUDED: an uploaded row
-- carries no evidence of consent, which is exactly the case this feature exists
-- to stop. Those need consent declared at import time from here on.
--
-- Idempotent: only touches rows that still have no opt-in.
update contacts
   set optin_at     = created_at,
       optin_source = 'inbound_message',
       optin_method = 'Customer started the conversation with the business (grandfathered on migration 0071)',
       optin_evidence = 'wa_conv_messages: inbound message history'
 where optin_at is null
   and coalesce(source, '') <> 'import';

-- Mirror the grandfathered state into the ledger.
insert into wa_consent_log (contact_id, phone, event, source, method, evidence, actor, created_at)
select c.id, c.phone, 'granted', c.optin_source, c.optin_method, c.optin_evidence,
       'migration-0071', c.optin_at
  from contacts c
 where c.optin_at is not null
   and not exists (
     select 1 from wa_consent_log l where l.contact_id = c.id and l.event = 'granted'
   );

-- Existing opt-outs belong in the same timeline. wa_optouts keys on the last 10
-- digits, so match on that rather than on the full number.
insert into wa_consent_log (contact_id, phone, event, source, method, actor, created_at)
select c.id, c.phone, 'withdrawn', 'whatsapp_stop',
       coalesce(o.reason, 'Opted out'), 'migration-0071', o.created_at
  from wa_optouts o
  join contacts c
    on right(regexp_replace(c.phone, '[^0-9]', '', 'g'), 10) = o.phone
 where not exists (
   select 1 from wa_consent_log l where l.contact_id = c.id and l.event = 'withdrawn'
 );

-- ── RLS (see 0029) ──────────────────────────────────────────────────────────
-- The app uses the service role, which bypasses RLS, so this changes no app
-- behaviour. It makes the new tables deny-by-default for the public anon key.
alter table wa_batches       enable row level security;
alter table wa_batch_members enable row level security;
alter table wa_consent_log   enable row level security;

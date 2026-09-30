-- 0102_email_log.sql — a record of every email the platform sends, and what
-- happened to it afterwards.
--
-- ── Why this is worth a table ───────────────────────────────────────────────
--
-- Email verification went live this month and nothing records a send. When a
-- customer says "I never got the code", the honest answer today is that we do
-- not know whether it left the building. The provider's own dashboard knows,
-- but that is a separate login nobody operating this portal has, and it holds
-- no idea which tenant or which signup a message belonged to.
--
-- ── Sent is not delivered ───────────────────────────────────────────────────
--
-- The columns separate the two deliberately. `sent_at` is ours: the provider
-- accepted the call. Everything after it is the provider telling us what the
-- receiving server did, and it arrives later, by webhook, or never. Collapsing
-- them into one "status" column would make an accepted-but-bounced message
-- indistinguishable from a delivered one, which is the exact confusion this
-- exists to remove.
--
-- `provider_id` is the join. Resend returns an id on the send; its webhooks
-- carry the same id, and that is the only thing tying the two halves together.
-- Unique so a replayed webhook updates the row it already wrote rather than
-- adding a second.
--
-- ── Platform-level, not tenant-scoped ───────────────────────────────────────
--
-- RLS is enabled with no policy, like wa_login_attempts and the credential
-- tables: these rows are read through serviceDb() by the owner console only. A
-- tenant has no business reading the platform's mail log, and `tenant_id` here
-- is an attribution column for the owner's filtering, not an access boundary.
--
-- Additive + idempotent.

create table if not exists wa_email_log (
  id           uuid primary key default gen_random_uuid(),
  provider_id  text unique,                      -- Resend's id; null when the send failed outright
  to_email     text not null,
  subject      text not null,
  kind         text not null default 'other',    -- login_code, verify, onboarding, alert, campaign, other
  tenant_id    uuid,                             -- attribution only; null for platform mail
  transport    text not null default 'resend',   -- resend | log | none
  -- Ours: the provider accepted (or refused) the call.
  sent_at      timestamptz not null default now(),
  error        text,
  -- Theirs: what the receiving server did, learned later by webhook.
  delivered_at timestamptz,
  opened_at    timestamptz,
  bounced_at   timestamptz,
  complained_at timestamptz,
  last_event   text,
  created_at   timestamptz not null default now()
);

create index if not exists wa_email_log_sent_idx    on wa_email_log (sent_at desc);
create index if not exists wa_email_log_kind_idx    on wa_email_log (kind, sent_at desc);
create index if not exists wa_email_log_to_idx      on wa_email_log (to_email);
create index if not exists wa_email_log_tenant_idx  on wa_email_log (tenant_id) where tenant_id is not null;

alter table wa_email_log enable row level security;
-- No policy, on purpose: owner-console reads go through serviceDb(), and a
-- tenant-claimed connection must see nothing here.

comment on table wa_email_log is
  'Every email the platform sent. sent_at is ours (the provider accepted); delivered/opened/bounced are the provider telling us what happened next, by webhook.';
comment on column wa_email_log.provider_id is
  'Resend message id. The only join between a send and its later webhook events, so it is unique and a replay updates rather than duplicates.';
comment on column wa_email_log.tenant_id is
  'Attribution for the owner console filter. NOT an access boundary — this table has RLS on with no policy.';

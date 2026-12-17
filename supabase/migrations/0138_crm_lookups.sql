-- 0138_crm_lookups.sql — the saved copy of what the CRM says about a person
-- (lib/crmlookup.ts), used to decide who the AI answers (lib/aiaudience.ts).
--
-- Deciding runs on every message the AI might answer; asking LeadSquared every
-- time would exhaust its rate limit, so the answer is kept for a few hours.
--
-- Kept small on purpose: the business, the last ten digits of the phone, and
-- per CRM record only the fields the business's rules read plus the record id,
-- stage and owner (a hand-off task needs those). Never the whole lead. Removed
-- by the one-person erase (lib/personerase.ts).
--
-- Until this runs, every decision asks LeadSquared live: slower, still right.
-- Idempotent: safe to re-run.

create table if not exists wa_crm_lookups (
  tenant_id   uuid not null references tenants(id) on delete cascade,
  phone10     text not null check (phone10 ~ '^[0-9]{10}$'),
  leads       jsonb not null default '[]'::jsonb,
  fields      text[] not null default '{}',
  ok          boolean not null default false,
  checked_at  timestamptz not null default now(),
  failed_at   timestamptz,
  primary key (tenant_id, phone10)
);

comment on table wa_crm_lookups is
  'Saved CRM answer per person (last 10 digits) for AI audience rules: only the fields the rules read + record id, stage, owner. Erased with the person.';

alter table wa_crm_lookups enable row level security;
drop policy if exists tenant_isolation on wa_crm_lookups;
create policy tenant_isolation on wa_crm_lookups for all to authenticated
  using (tenant_id = current_tenant())
  with check (tenant_id = current_tenant());

-- When the AI last decided NOT to answer a chat because of the business's
-- audience rules. The every-minute backstop skips a chat whose latest message
-- has already been decided, so chats left to the team never crowd out the
-- ones the AI should answer (and are not re-checked every minute).
alter table wa_conversations add column if not exists ai_audience_skip_at timestamptz;

comment on column wa_conversations.ai_audience_skip_at is
  'Last time the AI audience rules left this chat to the team (lib/aiaudienceplan.ts). Compared with last_inbound_at: a newer message is decided again.';

-- When the AI last replied in a chat, on any channel (FAQ, saved answer, or a
-- generated one; hand-off messages included). Live Chat's "The AI replied"
-- filter reads it so a person can review what the AI has been saying.
-- ai_reply_count is NOT reused: Instagram and Messenger cap comment replies on it.
alter table wa_conversations add column if not exists last_ai_reply_at timestamptz;
create index if not exists wa_conversations_last_ai_reply_idx on wa_conversations (tenant_id, last_ai_reply_at desc) where last_ai_reply_at is not null;

comment on column wa_conversations.last_ai_reply_at is
  'Last AI reply in this chat on any channel (lib/store.ts noteAiReply). Drives the Live Chat "The AI replied" filter.';

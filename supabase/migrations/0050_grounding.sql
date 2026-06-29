-- ── Grounding observability (anti-hallucination, layer L3) ───────────────────
-- Persists what the GroundingFirewall + retrieval-confidence band saw and did on
-- each AI reply, and stores the verdicts of the async semantic auditor (L4). Every
-- firewall action becomes a queryable KB-gap signal; every flagged reply is
-- inspectable by an admin WITHOUT silencing the bot.
--
-- Idempotent and additive: only new columns + one new table. Safe to run before
-- the code that writes to them ships (the columns simply stay null until then).

-- 1) Per-message grounding metadata, written fire-and-forget alongside each reply.
alter table wa_conv_messages add column if not exists coverage_band      text;            -- 'none' | 'thin' | 'solid'
alter table wa_conv_messages add column if not exists top_sim            double precision; -- best retrieved-chunk similarity
alter table wa_conv_messages add column if not exists grounding_deferred boolean not null default false; -- firewall replaced a specific with a deferral
alter table wa_conv_messages add column if not exists grounding_stripped jsonb;           -- [{cls,original,disposition,replacement}] the firewall acted on

-- 2) Close the router↔conversation link so a router event can be tied to a chat.
alter table wa_router_events add column if not exists conversation_id uuid references wa_conversations(id) on delete set null;
create index if not exists wa_router_events_conv_idx on wa_router_events (conversation_id);

-- 3) Async semantic-grounding audit verdicts (the L4 auditor). One row per reply
--    that the auditor reviewed; grounded=false rows are the ones an admin reviews.
create table if not exists wa_grounding_audits (
  id                   uuid primary key default gen_random_uuid(),
  conversation_id      uuid references wa_conversations(id) on delete cascade,
  message_id           uuid references wa_conv_messages(id) on delete set null,
  question             text,
  reply                text,
  coverage_band        text,
  top_sim              double precision,
  used_chunks          int,
  chunk_sims           double precision[],
  grounded             boolean,                 -- auditor verdict: every claim entailed by context?
  unsupported_claims   jsonb,                   -- claims with no support in the retrieved context
  dropped_subquestions jsonb,                   -- parts of a multi-part question the reply skipped
  sanitizer_actions    jsonb,                   -- what the deterministic firewall already did this turn
  model                text,                    -- the audit model used
  created_at           timestamptz not null default now()
);
create index if not exists wa_grounding_audits_created_idx on wa_grounding_audits (created_at desc);
create index if not exists wa_grounding_audits_conv_idx on wa_grounding_audits (conversation_id);
-- The hot query: surface only the FLAGGED replies for admin review.
create index if not exists wa_grounding_audits_flagged_idx on wa_grounding_audits (created_at desc) where grounded = false;

-- 4) RLS backstop (the app uses the service role, which bypasses RLS; this denies
--    the public anon/authenticated PostgREST roles by default — matches 0029).
alter table wa_grounding_audits enable row level security;

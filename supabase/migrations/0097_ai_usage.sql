-- 0097_ai_usage.sql — meter the AI, per tenant, per month.
--
-- ── The leak ────────────────────────────────────────────────────────────────
--
-- tenantsecrets.ts registers GEMINI_API_KEY with the "platform" fallback: a
-- tenant who has not set their own key uses Mindbird's. That was a deliberate
-- choice and it is still the right one — an AI reply failing is worse for the
-- customer than an AI reply the platform paid for.
--
-- What was missing is the other half. Every AI reply, every knowledge-base
-- embedding and every voice-note transcription for every tenant was billed to
-- one Google account, unmetered, with no way to attribute a spike to a tenant
-- or to stop one. The module's own comment calls it "the cost leak".
--
-- The web-chat widget made it concrete: it is public, it runs an LLM turn per
-- message, and until 0094 it had no rate limit. A single scraped site key was
-- an open tap on somebody else's Google bill.
--
-- ── Operations, not tokens ──────────────────────────────────────────────────
--
-- Cost correlates with tokens, and this counts OPERATIONS. That is a
-- deliberate trade, and the honest description is "a bound, not an invoice":
-- an operation's output is already capped (GEMINI_CHAT_MAX_TOKENS), so N
-- operations bounds the spend at N × that ceiling.
--
-- Counting tokens properly means reading usageMetadata off every response at
-- every call site in llm.ts, kb.ts and voice.ts, and a meter that is threaded
-- through a dozen call sites is a meter with a hole in it the first time
-- somebody adds a thirteenth. One chokepoint that is always right beats an
-- accurate one that is sometimes bypassed.
--
-- ── Who is metered ──────────────────────────────────────────────────────────
--
-- Only tenants spending the PLATFORM's money:
--
--   • a tenant with their own GEMINI_API_KEY is billed by Google directly and
--     is none of Mindbird's business
--   • the company tenant operates the platform and pays that bill, so metering
--     it would be counting its own money against itself
--
-- Both exemptions are decided in aibudget.ts, not here, because they are
-- policy rather than storage.

create table if not exists wa_ai_usage (
  tenant_id  uuid not null,
  -- 'YYYY-MM'. A calendar month rather than a rolling window, so what a tenant
  -- is told ("4,102 of 10,000 this month") matches what a person would count.
  period     text not null,
  calls      bigint not null default 0,
  updated_at timestamptz not null default now(),
  primary key (tenant_id, period)
);

comment on table wa_ai_usage is
  'AI operations per tenant per calendar month. Operations, not tokens — a bound on spend, not an invoice. See 0097.';

-- Tenant-scoped like every other table carrying a tenant_id (0085's list is
-- fixed, so a table created afterwards must ask). A tenant reads its own usage;
-- the owner reads everyone's through the service client.
alter table wa_ai_usage enable row level security;
drop policy if exists tenant_isolation on wa_ai_usage;
create policy tenant_isolation on wa_ai_usage for all to authenticated
  using (tenant_id = current_tenant())
  with check (tenant_id = current_tenant());

alter table wa_ai_usage
  alter column tenant_id set default coalesce(current_tenant(), '00000000-0000-0000-0000-000000000001'::uuid);

-- Count this operation and say whether it was allowed, in ONE statement.
--
-- Read-then-write would be a race, and the condition a cap exists for — a
-- runaway loop firing AI calls as fast as it can — is exactly the condition
-- that loses increments. This codebase has already paid for that once, when a
-- bare SELECT claim on the send queue re-sent 1,739 duplicate templates.
--
-- The increment happens even when the answer is no, so a tenant sitting on
-- their cap does not get one free call each time they pause.
create or replace function ai_usage_hit(p_tenant uuid, p_period text, p_limit bigint)
returns table (allowed boolean, used bigint)
language plpgsql
as $$
declare
  v_used bigint;
begin
  insert into wa_ai_usage as u (tenant_id, period, calls, updated_at)
  values (p_tenant, p_period, 1, now())
  on conflict (tenant_id, period) do update
    set calls = u.calls + 1, updated_at = now()
  returning u.calls into v_used;

  return query select (p_limit <= 0 or v_used <= p_limit), v_used;
end $$;

revoke all on function ai_usage_hit(uuid, text, bigint) from public;
grant execute on function ai_usage_hit(uuid, text, bigint) to service_role;

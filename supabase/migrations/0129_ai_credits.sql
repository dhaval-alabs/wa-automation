-- 0129_ai_credits.sql — Mindbird AI for every business, metered in rupees.
--
-- ── What changes ────────────────────────────────────────────────────────────
--
-- Until now a business without its own Gemini key had no AI at all (since
-- 18 Nov 2026, tenantsecrets.ts). From here on the default is Mindbird's own
-- Gemini, inside a monthly allowance of AI CREDITS that comes with the plan,
-- topped up by AI packs. A business that wants another model, or no ceiling,
-- adds its own key and is billed by its provider directly.
--
-- ── Credits are money, not calls ────────────────────────────────────────────
--
-- One credit = a fixed amount of what Google actually charged us (default
-- Rs 0.60, AI_CREDIT_PAISE), which is about one AI reply on a tuned 3.5 Flash.
-- Every call's real token counts come back on the response, are priced
-- (aipricing.ts) and recorded here. So:
--   • a retry, a tool-call second turn or a question rewrite can never be
--     counted as an extra "reply": only what it cost is counted;
--   • a heavy image, PDF or voice note costs more credits, so the margin on
--     an AI pack holds whatever the tenant sends;
--   • if Google changes its prices, the price table changes and the cap
--     still means the same amount of money.
--
-- Cost is stored in micro-US-dollars (Google bills in USD) as integers.
-- Rupees are derived at read time with USD_INR_RATE.

-- ── The allowance: plan + packs ─────────────────────────────────────────────

alter table wa_plans add column if not exists ai_credits_month int
  check (ai_credits_month is null or ai_credits_month >= 0);    -- NULL = no ceiling
comment on column wa_plans.ai_credits_month is
  'Mindbird AI credits included per month (1 credit = AI_CREDIT_PAISE of real Gemini cost, about one reply). NULL = no ceiling. See 0129.';

update wa_plans set ai_credits_month = case tier
  when 'starter'    then 300
  when 'inbox'      then 300
  when 'growth'     then 1000
  when 'scale'      then 3000
  when 'enterprise' then 8000
  else ai_credits_month end
where ai_credits_month is null;

alter table wa_addons drop constraint if exists wa_addons_kind_check;
alter table wa_addons add constraint wa_addons_kind_check check (kind in ('storage', 'history', 'seat', 'number', 'ai'));
alter table wa_addons add column if not exists ai_credits int check (ai_credits is null or ai_credits > 0);

insert into wa_addons (code, name, kind, ai_credits, price_monthly_paise, aed_price_monthly_fils, sort) values
  ('ai_1k',  'AI credits, 1,000 a month',  'ai', 1000,   119900, null, 20),
  ('ai_5k',  'AI credits, 5,000 a month',  'ai', 5000,   499900, null, 21),
  ('ai_15k', 'AI credits, 15,000 a month', 'ai', 15000, 1199900, null, 22)
on conflict (code) do update set
  name = excluded.name, kind = excluded.kind, ai_credits = excluded.ai_credits,
  price_monthly_paise = excluded.price_monthly_paise, sort = excluded.sort;

-- ── This month, per business: what Mindbird's key has cost ──────────────────
--
-- wa_ai_usage (0097) stays the one row per business per month that the cap is
-- checked against. It gains the money and a short burst window.

alter table wa_ai_usage add column if not exists cost_micros bigint not null default 0;
alter table wa_ai_usage add column if not exists burst_started_at timestamptz;
alter table wa_ai_usage add column if not exists burst_calls int not null default 0;

-- ── The ledger: every model call, per day, for the owner's spend view ───────
--
-- One row per business × day × model × purpose × whose key. Recorded for
-- EVERY key, not just ours: the company's own spend is still Mindbird's cost,
-- and a business on its own key shows what its AI would have cost us.

create table if not exists wa_ai_spend (
  tenant_id     uuid not null references tenants(id) on delete cascade,
  day           date not null,                       -- UTC
  provider      text not null,                       -- google | openai | anthropic
  model         text not null,
  purpose       text not null,                       -- reply, rewrite, embed, voice, brief, …
  key_source    text not null check (key_source in ('platform', 'own', 'company')),
  calls         bigint not null default 0,
  input_tokens  bigint not null default 0,
  cached_tokens bigint not null default 0,
  output_tokens bigint not null default 0,
  cost_micros   bigint not null default 0,
  updated_at    timestamptz not null default now(),
  primary key (tenant_id, day, provider, model, purpose, key_source)
);
create index if not exists wa_ai_spend_day_idx on wa_ai_spend (day);

comment on table wa_ai_spend is
  'AI spend ledger: tokens and cost (micro-USD) per business, day, model, purpose and key owner. See 0129.';

alter table wa_ai_spend enable row level security;
drop policy if exists tenant_isolation on wa_ai_spend;
create policy tenant_isolation on wa_ai_spend for all to authenticated
  using (tenant_id = current_tenant())
  with check (tenant_id = current_tenant());

-- ── May this call run? (Mindbird's key only) ────────────────────────────────
--
-- Checked BEFORE the call, in one statement under a row lock, against three
-- ceilings: the business's allowance (in micro-USD), the platform's monthly
-- budget across all businesses on our key, and a burst of calls in 10 minutes
-- (a runaway loop). The cost itself is added AFTER the call by
-- ai_spend_record, because only then is it known. Concurrent calls can each
-- pass the check before either records its cost, so the allowance can be
-- overshot by the calls in flight at that moment — bounded, and stated.

create or replace function ai_meter_check(
  p_tenant uuid, p_period text, p_cost_limit bigint, p_burst_limit int, p_platform_limit bigint
) returns table (allowed boolean, reason text, used_micros bigint)
language plpgsql as $$
declare
  v_cost  bigint;
  v_start timestamptz;
  v_burst int;
  v_all   bigint;
begin
  insert into wa_ai_usage (tenant_id, period) values (p_tenant, p_period)
  on conflict (tenant_id, period) do nothing;

  select u.cost_micros, u.burst_started_at, u.burst_calls into v_cost, v_start, v_burst
  from wa_ai_usage u where u.tenant_id = p_tenant and u.period = p_period
  for update;

  if p_cost_limit is not null and v_cost >= p_cost_limit then
    return query select false, 'allowance'::text, v_cost; return;
  end if;

  if p_platform_limit is not null then
    select coalesce(sum(u.cost_micros), 0) into v_all from wa_ai_usage u where u.period = p_period;
    if v_all >= p_platform_limit then
      return query select false, 'platform'::text, v_cost; return;
    end if;
  end if;

  if v_start is null or v_start < now() - interval '10 minutes' then
    v_start := now(); v_burst := 0;
  end if;
  if p_burst_limit > 0 and v_burst >= p_burst_limit then
    return query select false, 'burst'::text, v_cost; return;
  end if;

  update wa_ai_usage u
  set calls = u.calls + 1, burst_started_at = v_start, burst_calls = v_burst + 1, updated_at = now()
  where u.tenant_id = p_tenant and u.period = p_period;

  return query select true, null::text, v_cost;
end $$;

-- ── Record what a call cost ─────────────────────────────────────────────────

create or replace function ai_spend_record(
  p_tenant uuid, p_day date, p_provider text, p_model text, p_purpose text, p_key_source text,
  p_input bigint, p_cached bigint, p_output bigint, p_cost bigint
) returns void
language plpgsql as $$
begin
  insert into wa_ai_spend as s
    (tenant_id, day, provider, model, purpose, key_source, calls, input_tokens, cached_tokens, output_tokens, cost_micros, updated_at)
  values
    (p_tenant, p_day, p_provider, p_model, p_purpose, p_key_source, 1, p_input, p_cached, p_output, p_cost, now())
  on conflict (tenant_id, day, provider, model, purpose, key_source) do update set
    calls         = s.calls + 1,
    input_tokens  = s.input_tokens + excluded.input_tokens,
    cached_tokens = s.cached_tokens + excluded.cached_tokens,
    output_tokens = s.output_tokens + excluded.output_tokens,
    cost_micros   = s.cost_micros + excluded.cost_micros,
    updated_at    = now();

  -- Only Mindbird's key counts against the allowance.
  if p_key_source = 'platform' then
    insert into wa_ai_usage as u (tenant_id, period, cost_micros, updated_at)
    values (p_tenant, to_char(p_day, 'YYYY-MM'), p_cost, now())
    on conflict (tenant_id, period) do update set
      cost_micros = u.cost_micros + excluded.cost_micros, updated_at = now();
  end if;
end $$;

revoke all on function ai_meter_check(uuid, text, bigint, int, bigint) from public, anon, authenticated;
grant execute on function ai_meter_check(uuid, text, bigint, int, bigint) to service_role;
revoke all on function ai_spend_record(uuid, date, text, text, text, text, bigint, bigint, bigint, bigint) from public, anon, authenticated;
grant execute on function ai_spend_record(uuid, date, text, text, text, text, bigint, bigint, bigint, bigint) to service_role;

-- ── One chat cannot run away: AI replies per conversation per day ───────────
--
-- A bot-to-bot loop, or somebody pasting messages at the assistant all day,
-- is one conversation burning AI. Each AI reply counts here; past the day's
-- limit (AI_CONV_DAILY_LIMIT, default 40) that chat goes to the team instead.
-- Applies on EVERY key, own keys included: the loop costs them money too.
-- conv_key is platform:contact, which is how generateReply knows the chat.

create table if not exists wa_ai_conv_daily (
  tenant_id  uuid not null references tenants(id) on delete cascade,
  conv_key   text not null,
  day        date not null,
  replies    int  not null default 0,
  primary key (tenant_id, conv_key, day)
);
create index if not exists wa_ai_conv_daily_day_idx on wa_ai_conv_daily (day);

alter table wa_ai_conv_daily enable row level security;
drop policy if exists tenant_isolation on wa_ai_conv_daily;
create policy tenant_isolation on wa_ai_conv_daily for all to authenticated
  using (tenant_id = current_tenant())
  with check (tenant_id = current_tenant());

-- Count one AI reply if it is allowed, in one statement: the conditional
-- update only fires under the limit, so two replies racing for the last slot
-- cannot both get it.
create or replace function ai_conv_hit(p_tenant uuid, p_key text, p_day date, p_limit int)
returns boolean
language plpgsql as $$
declare
  v_n int;
begin
  insert into wa_ai_conv_daily (tenant_id, conv_key, day, replies) values (p_tenant, p_key, p_day, 0)
  on conflict (tenant_id, conv_key, day) do nothing;
  update wa_ai_conv_daily c set replies = c.replies + 1
  where c.tenant_id = p_tenant and c.conv_key = p_key and c.day = p_day
    and (p_limit <= 0 or c.replies < p_limit)
  returning c.replies into v_n;
  return v_n is not null;
end $$;

revoke all on function ai_conv_hit(uuid, text, date, int) from public, anon, authenticated;
grant execute on function ai_conv_hit(uuid, text, date, int) to service_role;

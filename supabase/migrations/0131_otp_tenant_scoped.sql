-- 0131_otp_tenant_scoped.sql — a one-time code belongs to ONE business.
--
-- ── The bug ──────────────────────────────────────────────────────────────────
--
-- 0087 made wa_otp_codes' key (tenant_id, phone), so two businesses CAN each
-- hold a code for the same phone. The two functions that read and write those
-- rows (0059) never learned that: both find the row by `where phone = p_phone`.
--
-- On a confined client RLS hid the other business's row, so that was harmless.
-- But the company runs on the unconfined service client (tenantcontext.ts
-- runAsCompany), as does everybody while enforcement is off — and there
-- `where phone = p_phone` matches every business's row for that customer:
--
--   • business B sends a code to a customer → it OVERWRITES the code the
--     company sent the same customer a minute earlier (or vice versa), so the
--     first one stops working;
--   • B's customer guesses → the guesses are counted against, and the
--     successful verify CONSUMES, whichever business's row the lock found.
--
-- ── The change ───────────────────────────────────────────────────────────────
--
-- New overloads that take the business explicitly — p_tenant_id first — and
-- touch only (p_tenant_id, p_phone). The app passes the business it is working
-- for (src/lib/otp.ts: the context's tenant, else the company).
--
-- The tenant is also CHECKED: on a confined client (current_tenant() is set)
-- a p_tenant_id naming any other business is refused outright, so the new
-- parameter cannot be used to reach past RLS. On the service client there is
-- no claim to check against; the service role bypasses RLS anyway and the app
-- is the only caller.
--
-- Platform-level codes — signup's phone proof, sign-in recovery by WhatsApp,
-- and emailed password-reset codes (row key "email:<address>",
-- src/lib/passwordreset.ts) — belong to no business yet (signup) or to the
-- platform's own sign-in, and are sent from the platform's number or mailbox.
-- They are filed under the COMPANY tenant, which is exactly where the column
-- default already put them, so no existing row moves.
--
-- ── Safe to apply on the live database, before OR after the code deploy ─────
--
-- • No table change, no row rewritten, nothing dropped. Only functions.
-- • The OLD signatures stay, so the code that is deployed today keeps working:
--   they now delegate to the new functions for coalesce(current_tenant(),
--   company) — i.e. the confined tenant, else the company. For the company and
--   for a confined business that is the row they were already getting; for a
--   service-client caller it stops matching another business's row.
-- • New code deployed BEFORE this migration falls back to the old signatures
--   when the new ones are missing (otp.ts otpRpc), so there is no window in
--   which codes cannot be sent.
-- • Idempotent: every statement is create-or-replace.
--
-- ── Needs 0088 for two businesses to hold the SAME phone ─────────────────────
--
-- Until 0088 drops wa_otp_codes_phone_global_uq, a second business cannot
-- insert a row for a phone another business already has. The function then
-- raises (the app answers "OTP store unavailable") rather than taking over the
-- other business's row — refusing is the safe direction.

-- ── reserve one send, for one business ──────────────────────────────────────
create or replace function otp_reserve_send(
  p_tenant_id uuid, p_phone text, p_hash text, p_expires timestamptz,
  p_cooldown_s int, p_daily_cap int, p_now timestamptz
) returns table(allowed boolean, retry_after int, reason text)
language plpgsql as $$
declare
  r wa_otp_codes%rowtype;
  t uuid := coalesce(p_tenant_id, current_tenant(), '00000000-0000-0000-0000-000000000001'::uuid);
  sent_today int;
  since numeric;
  n int;
begin
  if current_tenant() is not null and t <> current_tenant() then
    raise exception 'otp_reserve_send: tenant % is not the caller''s tenant', t using errcode = '42501';
  end if;

  select * into r from wa_otp_codes where tenant_id = t and phone = p_phone for update;

  if not found then
    -- ON CONFLICT DO NOTHING (no target): a concurrent first send for the same
    -- (tenant, phone) wins the insert and this one falls through to the locked
    -- re-read below, instead of failing on the primary key as 0059 did.
    insert into wa_otp_codes(tenant_id, phone, code_hash, expires_at, attempts, last_sent_at, sends_today, sends_day)
    values (t, p_phone, p_hash, p_expires, 0, p_now, 1, (p_now at time zone 'UTC')::date)
    on conflict do nothing;
    get diagnostics n = row_count;
    if n > 0 then
      allowed := true; retry_after := 0; reason := 'ok'; return next; return;
    end if;

    select * into r from wa_otp_codes where tenant_id = t and phone = p_phone for update;
    if not found then
      -- The conflict was not this business's row: it is the pre-0088 global
      -- key on phone, held by another business. Never take that row over.
      raise exception 'otp_reserve_send: another business holds a code for this phone under the global key; apply 0088_drop_global_unique_keys.sql'
        using errcode = '23505';
    end if;
  end if;

  since := extract(epoch from (p_now - r.last_sent_at));
  if since < p_cooldown_s then
    allowed := false; retry_after := ceil(p_cooldown_s - since)::int; reason := 'cooldown'; return next; return;
  end if;

  sent_today := case when r.sends_day = (p_now at time zone 'UTC')::date then r.sends_today else 0 end;
  if sent_today >= p_daily_cap then
    allowed := false; retry_after := 0; reason := 'daily_cap'; return next; return;
  end if;

  update wa_otp_codes set
    code_hash = p_hash, expires_at = p_expires, attempts = 0,
    last_sent_at = p_now, sends_today = sent_today + 1, sends_day = (p_now at time zone 'UTC')::date
  where tenant_id = t and phone = p_phone;
  allowed := true; retry_after := 0; reason := 'ok'; return next; return;
end;
$$;

comment on function otp_reserve_send(uuid, text, text, timestamptz, int, int, timestamptz) is
  'Reserve one OTP send for (tenant, phone): cooldown + daily cap under a row lock, then stamp the new hash. 0131: per business.';

-- ── claim one verify attempt, for one business ──────────────────────────────
create or replace function otp_claim_attempt(
  p_tenant_id uuid, p_phone text, p_max int, p_now timestamptz
) returns table(ok boolean, out_hash text, reason text)
language plpgsql as $$
declare
  r wa_otp_codes%rowtype;
  t uuid := coalesce(p_tenant_id, current_tenant(), '00000000-0000-0000-0000-000000000001'::uuid);
begin
  if current_tenant() is not null and t <> current_tenant() then
    raise exception 'otp_claim_attempt: tenant % is not the caller''s tenant', t using errcode = '42501';
  end if;

  select * into r from wa_otp_codes where tenant_id = t and phone = p_phone for update;
  if not found or r.code_hash = '' then
    ok := false; out_hash := ''; reason := 'no_active_code'; return next; return;
  end if;
  if r.expires_at < p_now then
    ok := false; out_hash := ''; reason := 'expired'; return next; return;
  end if;
  if r.attempts >= p_max then
    ok := false; out_hash := ''; reason := 'too_many_attempts'; return next; return;
  end if;
  update wa_otp_codes set attempts = r.attempts + 1 where tenant_id = t and phone = p_phone;
  ok := true; out_hash := r.code_hash; reason := 'claimed'; return next; return;
end;
$$;

comment on function otp_claim_attempt(uuid, text, int, timestamptz) is
  'Claim one OTP verify attempt for (tenant, phone) under a row lock and return the stored hash. 0131: per business.';

-- ── the 0059 signatures, kept for the code deployed today ───────────────────
-- Same names, arguments and result columns, so `create or replace` is allowed
-- and nothing that calls them changes. They now act for the confined tenant,
-- else the company — never for whichever business's row matched the phone.
create or replace function otp_reserve_send(
  p_phone text, p_hash text, p_expires timestamptz,
  p_cooldown_s int, p_daily_cap int, p_now timestamptz
) returns table(allowed boolean, retry_after int, reason text)
language sql as $$
  select * from otp_reserve_send(
    coalesce(current_tenant(), '00000000-0000-0000-0000-000000000001'::uuid),
    p_phone, p_hash, p_expires, p_cooldown_s, p_daily_cap, p_now);
$$;

create or replace function otp_claim_attempt(
  p_phone text, p_max int, p_now timestamptz
) returns table(ok boolean, out_hash text, reason text)
language sql as $$
  select * from otp_claim_attempt(
    coalesce(current_tenant(), '00000000-0000-0000-0000-000000000001'::uuid),
    p_phone, p_max, p_now);
$$;

-- PostgREST resolves an RPC from its schema cache; without a reload the new
-- overloads are invisible (PGRST202) until the next restart. otp.ts falls back
-- to the old signatures meanwhile, so this is about speed, not correctness.
notify pgrst, 'reload schema';

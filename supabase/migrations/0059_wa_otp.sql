-- ── WhatsApp OTP service ──────────────────────────────────────────────────────
-- The portal replaces the old BSP's OTP delivery (which lost send rights when
-- our app became the numbers' sole sender during the migration). Full service:
-- /api/otp/send generates a 6-digit code, stores only its HASH here, and sends
-- a Meta AUTHENTICATION template; /api/otp/verify checks a submitted code.
--
-- One row per phone (the latest code wins). The row also carries the per-phone
-- abuse counters: resend cooldown (last_sent_at), a daily send cap
-- (sends_today/sends_day), and a verify-attempt cap (attempts). A consumed or
-- replaced code just overwrites the row — counters survive, plaintext never
-- exists anywhere.
--
-- Additive + idempotent.

create table if not exists wa_otp_codes (
  phone        text primary key,                      -- digits only
  code_hash    text not null,                         -- sha256(phone:code:secret); "" once consumed
  expires_at   timestamptz not null,
  attempts     int not null default 0,                -- wrong guesses against the active code
  last_sent_at timestamptz not null default now(),    -- resend cooldown anchor
  sends_today  int not null default 1,                -- sends within sends_day
  sends_day    date not null default current_date,
  created_at   timestamptz not null default now()
);

comment on table wa_otp_codes is
  'Active WhatsApp OTP per phone (hash only) + per-phone rate/attempt counters. Codes are sent as Meta AUTHENTICATION templates.';

-- The caps MUST be enforced atomically: a read-modify-write in app code lets
-- concurrent requests all pass the same stale gate (brute-forcing the code or
-- flooding the number). These functions do the check + counter mutation under a
-- row lock (SELECT ... FOR UPDATE), so N concurrent calls serialize correctly.
-- Idempotent (create or replace).

-- Reserve one send: enforce cooldown + per-day cap atomically, then stamp the
-- new hash. Returns allowed + (on cooldown) seconds to wait. The caller sends
-- the WhatsApp template only when allowed=true. sends_day is the UTC date, to
-- match the app's day boundary.
create or replace function otp_reserve_send(
  p_phone text, p_hash text, p_expires timestamptz,
  p_cooldown_s int, p_daily_cap int, p_now timestamptz
) returns table(allowed boolean, retry_after int, reason text)
language plpgsql as $$
declare
  r wa_otp_codes%rowtype;
  sent_today int;
  since numeric;
begin
  select * into r from wa_otp_codes where phone = p_phone for update;

  if not found then
    insert into wa_otp_codes(phone, code_hash, expires_at, attempts, last_sent_at, sends_today, sends_day)
    values (p_phone, p_hash, p_expires, 0, p_now, 1, (p_now at time zone 'UTC')::date);
    allowed := true; retry_after := 0; reason := 'ok'; return next; return;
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
  where phone = p_phone;
  allowed := true; retry_after := 0; reason := 'ok'; return next; return;
end;
$$;

-- Claim one verify attempt: atomically reject if no active code / expired / cap
-- reached, else increment attempts and hand back the stored hash so the caller
-- compares it constant-time. Claiming the slot BEFORE the compare bounds the
-- number of guesses actually tested to p_max, even under concurrency.
create or replace function otp_claim_attempt(
  p_phone text, p_max int, p_now timestamptz
) returns table(ok boolean, out_hash text, reason text)
language plpgsql as $$
declare
  r wa_otp_codes%rowtype;
begin
  select * into r from wa_otp_codes where phone = p_phone for update;
  if not found or r.code_hash = '' then
    ok := false; out_hash := ''; reason := 'no_active_code'; return next; return;
  end if;
  if r.expires_at < p_now then
    ok := false; out_hash := ''; reason := 'expired'; return next; return;
  end if;
  if r.attempts >= p_max then
    ok := false; out_hash := ''; reason := 'too_many_attempts'; return next; return;
  end if;
  update wa_otp_codes set attempts = r.attempts + 1 where phone = p_phone;
  ok := true; out_hash := r.code_hash; reason := 'claimed'; return next; return;
end;
$$;

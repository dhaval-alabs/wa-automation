-- ── RLS backstop for wa_otp_codes ─────────────────────────────────────────────
-- 0059 created the OTP table without enabling row-level security; every other
-- application table is RLS-guarded (0029) so the public anon key can't read or
-- write rows via direct PostgREST. Close the gap: with RLS on and no policy,
-- anon/authenticated get deny-by-default while the app's service role (BYPASSRLS)
-- is unaffected. Without this, the anon key could read phones with live codes /
-- counters (PII) and blank code_hash rows to DoS logins.
--
-- Idempotent.

alter table wa_otp_codes enable row level security;

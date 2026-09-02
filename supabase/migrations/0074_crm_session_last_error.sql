-- 0074_crm_session_last_error.sql — record WHY a buffered CRM session is stuck.
--
-- wa_crm_session tracked `attempts` but never the error, and the only copy of
-- the reason lived in a single per-tick settings row
-- (crm_session_flush_health.lastError). That row is rewritten on every flush
-- that has work to do, so ONE successful push for a fresh lead wiped the
-- explanation for every held row — and the health check, which reads
-- `held > 0 && lastError`, then reported LeadSquared as healthy while nine
-- conversations sat permanently unsent.
--
-- On 2 Sep that is exactly what happened: nine sessions held since 26 Aug
-- (activity type 210 deactivated), and the Settings panel flapped between
-- FAILING and OK depending on whether a held row happened to retry in the same
-- tick as a working one.
--
-- Storing the error per row makes the cause survive, and lets the health check
-- key off the rows themselves instead of a race.

alter table wa_crm_session add column if not exists last_error text;
alter table wa_crm_session add column if not exists last_attempt_at timestamptz;

-- The health check reads "held" rows (attempts > 0) oldest-first.
create index if not exists idx_crm_session_held
  on wa_crm_session(attempts, created_at) where attempts > 0;

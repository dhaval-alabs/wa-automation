-- 0092_tenant_preflight_probe.sql — let the application prove a tenant token
-- actually reaches Postgres, before it trusts one.
--
-- WHY THIS EXISTS
--
-- On 2026-09-18 enforcement was switched on with a SUPABASE_JWT_SECRET that did
-- not match the Supabase project. PostgREST could not verify the token, so
-- current_tenant() was NULL, so every policy's `tenant_id = current_tenant()`
-- was NULL, so every table read back EMPTY. The portal went blank with 22,819
-- messages sitting untouched in the database, and NOTHING raised — because RLS
-- denies by returning nothing rather than by erroring.
--
-- There was no way to find that out except by turning it on and watching the
-- screens empty. This function is that way.
--
-- WHY A FUNCTION RATHER THAN READING A TABLE
--
-- The obvious check is "read a row you know exists". It is a bad check twice
-- over: it needs a tenant that already has data, so it cannot validate a
-- brand-new tenant at all, and an empty result conflates "the token is broken"
-- with "this tenant genuinely has no rows yet" — the exact ambiguity that made
-- the incident invisible.
--
-- This reports what Postgres ITSELF saw, so the answer is unambiguous and needs
-- no data to exist. The caller signs a token for a known id and compares.
--
-- It reads no table, so it can never return anybody's data, and the probe id
-- the application uses is a synthetic uuid belonging to no tenant.
create or replace function mindbird_tenant_probe()
returns table (seen_tenant uuid, seen_role text)
language sql
stable
-- SECURITY INVOKER (the default), deliberately: the point is to report the role
-- and claim of the CALLER. A definer function would report this migration's
-- owner and always look healthy.
as $$
  select current_tenant(), current_user::text
$$;

comment on function mindbird_tenant_probe() is
  'Preflight: returns the tenant claim and role Postgres sees for this request. Reads no table. Used to prove a signed token works before enforcement is trusted.';

-- `authenticated` only. The probe reports the caller''s own claim and nothing
-- else, but there is no reason for an anonymous request to ask.
revoke all on function mindbird_tenant_probe() from public;
grant execute on function mindbird_tenant_probe() to authenticated;
grant execute on function mindbird_tenant_probe() to service_role;

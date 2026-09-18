-- 0090_tenant_secrets.sql — per-tenant credentials.
--
-- Two integrations still run on one set of credentials for the whole platform,
-- and they are wrong in different ways.
--
-- LeadSquared is the harmful one. There is a single LSQ_ACCESS_KEY, so every
-- tenant's leads, activities and owner syncs push into the COMPANY's CRM
-- account. A customer using the portal would be writing their prospects into
-- Analytix Labs' LeadSquared, and reading contacts back out of it. That is not
-- a limitation to document, it is a data leak with a business's customer list
-- in it.
--
-- Gemini is the expensive one. One GEMINI_API_KEY means every tenant's AI
-- replies, embeddings and transcriptions are billed to the platform, unmetered,
-- with no way to attribute or cap them.
--
-- The two want different answers, which is why this table stores a value and
-- the application decides the fallback rather than the schema. LeadSquared must
-- NOT fall back — a tenant who has not configured it simply has the integration
-- switched off, because the alternative is writing into someone else's CRM.
-- Gemini deliberately does fall back to the platform key, because an AI reply
-- failing is worse than an AI reply the platform paid for; that is today's
-- behaviour, and this makes it a choice instead of an accident.
--
-- Values are encrypted with a key derived from ADMIN_JWT_SECRET under its own
-- HKDF label, so a leaked database backup does not hand over every customer's
-- CRM credentials, and so this subsystem's key cannot decrypt the 2FA secrets
-- or verify a session.

create table if not exists tenant_secrets (
  tenant_id  uuid not null,
  -- The logical name, e.g. 'LSQ_ACCESS_KEY'. Not the env var it falls back to:
  -- the application owns that mapping, because which secrets may fall back at
  -- all is a policy decision and belongs next to the code that applies it.
  key        text not null,
  -- AES-256-GCM, 'v1.<iv>.<tag>.<ciphertext>'. Never a plaintext secret.
  value_enc  text not null,
  updated_at timestamptz not null default now(),
  updated_by text not null default '',
  primary key (tenant_id, key)
);

comment on table tenant_secrets is
  'Per-tenant integration credentials, encrypted at rest. The PK is (tenant_id, key) from the start — the mistake 0087 had to undo elsewhere.';

-- Tenant-scoped, with the same isolation 0085 applied to the other 59 tables.
-- Stated here rather than assumed: 0085 iterates a fixed list, so a table
-- created afterwards gets nothing unless it asks.
alter table tenant_secrets enable row level security;
drop policy if exists tenant_isolation on tenant_secrets;
create policy tenant_isolation on tenant_secrets for all to authenticated
  using (tenant_id = current_tenant())
  with check (tenant_id = current_tenant());

alter table tenant_secrets
  alter column tenant_id set default coalesce(current_tenant(), '00000000-0000-0000-0000-000000000001'::uuid);

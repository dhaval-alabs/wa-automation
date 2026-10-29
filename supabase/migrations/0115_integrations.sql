-- Integrations: a business connects its own tools (store, payments, booking,
-- CRM, forms) to Mindbird, and their events become WhatsApp messages.
--
-- One row per connected tool per business. What the tool sends arrives at
-- /api/integrations/<token>; the token in that URL is the connection's
-- identity, so only its sha256 is stored here, for lookup. The token itself and
-- the tool's own secrets (API keys, webhook signing secrets) live together in
-- secret_enc, AES-256-GCM under the tenant-secret key (src/lib/tenantsecrets.ts),
-- so a database backup hands over neither.
--
-- Safe to re-run.

create table if not exists wa_integrations (
  id                 uuid primary key default gen_random_uuid(),
  tenant_id          uuid not null default coalesce(current_tenant(), '00000000-0000-0000-0000-000000000001'::uuid),
  -- The catalogue id: shopify, woocommerce, razorpay, calendly, calcom, webhook…
  kind               text not null,
  status             text not null default 'connected' check (status in ('connected', 'paused')),
  -- Non-secret settings: a shop domain, which field holds the phone, default tags.
  config             jsonb not null default '{}'::jsonb,
  -- Encrypted JSON: the inbound token and the tool's own credentials.
  secret_enc         text not null,
  inbound_token_hash text not null unique,
  last_event_at      timestamptz,
  last_event_key     text,
  last_error         text,
  last_error_at      timestamptz,
  created_by         text not null default '',
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now(),
  -- One connection per tool per business, for now.
  unique (tenant_id, kind)
);

comment on table wa_integrations is
  'A business''s connected tools. Secrets and the inbound token are encrypted in secret_enc; the token is looked up by its sha256.';

alter table wa_integrations enable row level security;
drop policy if exists tenant_isolation on wa_integrations;
create policy tenant_isolation on wa_integrations for all to authenticated
  using (tenant_id = current_tenant())
  with check (tenant_id = current_tenant());

-- What each connection received, newest first: the answer to "is Shopify
-- actually calling us, and what happened to the last order?". external_id is
-- the tool's own delivery or event id; unique per connection, it is how a
-- retried delivery (every tool retries) is recognised and not acted on twice.
create table if not exists wa_integration_events (
  id             uuid primary key default gen_random_uuid(),
  tenant_id      uuid not null default coalesce(current_tenant(), '00000000-0000-0000-0000-000000000001'::uuid),
  integration_id uuid not null references wa_integrations(id) on delete cascade,
  external_id    text,
  event_key      text not null,
  -- processed | ignored (a topic nobody acts on) | duplicate | failed
  outcome        text not null,
  detail         text,
  -- The last four digits only: enough to recognise a test, not a phone book.
  phone_last4    text,
  created_at     timestamptz not null default now(),
  unique (integration_id, external_id)
);

create index if not exists wie_integration_idx on wa_integration_events (integration_id, created_at desc);

alter table wa_integration_events enable row level security;
drop policy if exists tenant_isolation on wa_integration_events;
create policy tenant_isolation on wa_integration_events for all to authenticated
  using (tenant_id = current_tenant())
  with check (tenant_id = current_tenant());

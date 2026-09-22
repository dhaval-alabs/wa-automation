-- 0093_tenant_api_keys.sql — per-tenant credentials for the integration API.
--
-- ── The gap this closes ──────────────────────────────────────────────────────
--
-- Thirteen routes — /api/broadcast, /api/contacts, /api/events, the six
-- /api/crm/* endpoints and the OTP pair — are each gated by ONE environment
-- variable: BROADCAST_API_KEY, CRM_API_KEY, CRM_PANEL_TOKEN, OTP_API_SECRET.
-- One key means one caller, and that caller is the company.
--
-- So a second tenant cannot use any of them. Not "with reduced features" —
-- at all. The only way to let a customer send a broadcast from their own
-- backend today is to hand them the company's key, and that key reads and
-- writes the COMPANY's contacts, conversations and templates. There is no
-- middle setting: the credential is the company's identity.
--
-- routescope.ts#companyScoped names the thirteen and says so out loud. This
-- table is the "when they land" it refers to: the tenant comes FROM the key.
--
-- ── Why a hash and not encryption ───────────────────────────────────────────
--
-- A key only ever needs to be VERIFIED, never read back. Storing it encrypted
-- would mean the application can decrypt every customer's key, which buys
-- nothing (nobody needs to see it twice) and costs a great deal (one leaked
-- HKDF key hands over every integration credential on the platform). So the
-- row holds sha256(key) and the plaintext exists exactly once, in the HTTP
-- response that created it.
--
-- SHA-256 rather than bcrypt/argon2 deliberately. Those exist to make GUESSING
-- expensive, which matters for a human-chosen password with maybe 30 bits of
-- entropy. These keys are 32 random bytes — 256 bits. No amount of hashing
-- work factor is relevant against that, and a KDF would add tens of
-- milliseconds to EVERY api call for no security gain at all.
--
-- ── Why a prefix column ─────────────────────────────────────────────────────
--
-- A hash cannot be shown to anyone, so without a prefix the portal would list
-- three indistinguishable rows called "key" and nobody could tell which one to
-- revoke. The prefix is the first 12 characters of the key — `mb_live_` plus
-- four — so it identifies a key in the UI and in a log line while leaving 234
-- bits of the secret unguessable.

create table if not exists tenant_api_keys (
  id          uuid primary key default gen_random_uuid(),
  tenant_id   uuid not null,
  -- sha256(raw key), hex. UNIQUE, which is what makes resolution a single
  -- indexed lookup: the presented key finds its own row, and that row names
  -- the tenant. No scan, and no way to resolve a key to the wrong tenant.
  key_hash    text not null unique,
  -- Non-secret. For telling two keys apart, never for authentication.
  prefix      text not null,
  name        text not null default '',
  -- Which endpoints this key may call: 'broadcast', 'contacts', 'events',
  -- 'crm', 'otp'. A key minted so a website can send OTPs must not also be
  -- able to broadcast to the tenant's entire contact list — that is the whole
  -- reason this is an array and not a boolean.
  scopes      text[] not null default '{}',
  created_at  timestamptz not null default now(),
  created_by  text not null default '',
  -- Throttled to one write per 5 minutes by the application: a column updated
  -- on every request would put a write in front of every API call.
  last_used_at timestamptz,
  -- Revocation is a timestamp, not a delete. "This key was live until the 4th"
  -- is the question asked after an incident, and a deleted row cannot answer
  -- it. Resolution ignores any row where this is set.
  revoked_at  timestamptz
);

comment on table tenant_api_keys is
  'Per-tenant integration API credentials. Stores sha256(key) only — the plaintext exists once, in the response that created it.';

create index if not exists tenant_api_keys_tenant_idx
  on tenant_api_keys (tenant_id, created_at desc);

-- Resolution filters on revoked_at is null, so keep that cheap.
create index if not exists tenant_api_keys_live_idx
  on tenant_api_keys (key_hash) where revoked_at is null;

-- Tenant-scoped, like 0090. 0085 iterates a fixed list of tables, so anything
-- created after it gets no policy unless it asks for one here.
alter table tenant_api_keys enable row level security;
drop policy if exists tenant_isolation on tenant_api_keys;
create policy tenant_isolation on tenant_api_keys for all to authenticated
  using (tenant_id = current_tenant())
  with check (tenant_id = current_tenant());

alter table tenant_api_keys
  alter column tenant_id set default coalesce(current_tenant(), '00000000-0000-0000-0000-000000000001'::uuid);

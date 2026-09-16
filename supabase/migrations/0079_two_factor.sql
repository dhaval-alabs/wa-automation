-- Two-factor authentication (TOTP) for every portal account.
--
-- Keyed by EMAIL rather than by wa_users.id on purpose: the owner account is
-- the env ADMIN_USER and has no wa_users row at all (see src/lib/auth.ts), so a
-- foreign key to wa_users would leave the single most privileged account in the
-- system as the only one that could not be protected. Email is the identifier
-- both login paths already share.
--
-- The secret is stored ENCRYPTED (AES-256-GCM, key derived from
-- ADMIN_JWT_SECRET via HKDF — see src/lib/twofactor.ts). A TOTP secret in
-- plaintext is a password-equivalent: anyone who reads this table could
-- generate valid codes forever and 2FA would be worth nothing. Encrypting with
-- a key that lives in the environment, not the database, means a database-only
-- compromise (a leaked service key, a bad backup) does not hand over the second
-- factor as well.

create table if not exists wa_user_2fa (
  email        text primary key,               -- lowercased; owner or wa_users member
  secret       text not null,                  -- AES-256-GCM, "v1.<iv>.<tag>.<ct>" base64url
  confirmed_at timestamptz,                    -- null = enrolment started, first code not yet proven
  backup_codes jsonb not null default '[]'::jsonb,  -- scrypt hashes of the UNUSED codes only
  last_step    bigint not null default 0,      -- highest TOTP time-step already spent (replay guard)
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now()
);

-- Only confirmed rows count as "protected"; an abandoned enrolment must never
-- read as enrolled, or someone who started setup and closed the tab would be
-- counted as covered while still being password-only.
create index if not exists wa_user_2fa_confirmed_idx
  on wa_user_2fa (confirmed_at)
  where confirmed_at is not null;

comment on column wa_user_2fa.last_step is
  'Highest TOTP 30s time-step already accepted. A code is refused if its step is <= this, so the same 6 digits cannot be replayed inside their own validity window.';

comment on column wa_user_2fa.backup_codes is
  'scrypt hashes (salt:hash) of the backup codes that have NOT been used. A code is removed from this array as it is spent, so each one works exactly once.';

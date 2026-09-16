-- Passkeys (WebAuthn) as a sign-in method.
--
-- Keyed by email for the same reason wa_user_2fa is (0079): the owner account
-- is the env ADMIN_USER and has no wa_users row, and the most privileged
-- account in the system should not be the one method that cannot be protected.
--
-- Why this is stronger than the password + TOTP it replaces at the login
-- screen: a passkey is bound to this exact domain by the browser, so the
-- phishing page that harvested a password and a live 6-digit code on some
-- lookalike domain gets nothing — the authenticator simply will not answer a
-- different origin. Nothing reusable is typed in, and nothing reusable is
-- stored here: the column below is a PUBLIC key, useless to whoever reads it.

create table if not exists wa_user_passkeys (
  id            uuid primary key default gen_random_uuid(),
  email         text not null,                 -- lowercased; owner or wa_users member
  credential_id text not null unique,          -- base64url, as the authenticator reports it
  public_key    text not null,                 -- base64url COSE public key — not a secret
  counter       bigint not null default 0,     -- signature counter; see note below
  transports    jsonb not null default '[]'::jsonb,
  device_name   text not null default '',      -- what the person called it, e.g. "MacBook Touch ID"
  backed_up     boolean not null default false,-- synced to a cloud keychain (iCloud, Google)
  created_at    timestamptz not null default now(),
  last_used_at  timestamptz
);

create index if not exists wa_user_passkeys_email_idx on wa_user_passkeys (email);

comment on column wa_user_passkeys.counter is
  'Authenticator signature counter, for cloned-authenticator detection. Synced passkeys (iCloud Keychain, Google Password Manager) legitimately stay at 0 forever, so a counter that does not advance is NOT treated as an attack.';

comment on column wa_user_passkeys.backed_up is
  'True when the credential is synced to a cloud keychain, i.e. it survives losing the device. A person whose only passkey is device-bound needs their backup codes kept somewhere safe.';

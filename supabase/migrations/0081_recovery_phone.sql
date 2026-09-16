-- Recovery phone: the number a password-reset code is sent to on WhatsApp.
--
-- Keyed by email like wa_user_2fa (0079) and wa_user_passkeys (0080), so the
-- env owner account is representable too — though see the note below, because
-- the owner cannot actually be reset this way.
--
-- VERIFIED IS THE WHOLE POINT. A number that has only been typed in is a claim;
-- a number that has answered a code is proof. Only a verified number may ever
-- receive a reset code, because otherwise "forgot password" would let anyone
-- who knows a colleague's email point the code at their own phone and take the
-- account. An unverified row is therefore inert, not a weaker version of a
-- verified one.
--
-- The reset it enables deliberately does NOT sign anyone in: it sets a new
-- password, and the second factor is still owed afterwards. Control of a
-- WhatsApp number must not be equivalent to access, which is exactly the
-- lesson of the 14 Sep hijack — the thing that was taken WAS a number.

create table if not exists wa_user_recovery (
  email       text primary key,              -- lowercased; owner or wa_users member
  phone       text not null,                 -- digits only, country code included
  verified_at timestamptz,                   -- null = claimed but never proved; unusable
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);

-- One phone cannot be the recovery number for two accounts: otherwise a single
-- compromised handset is a reset path into several people's accounts at once,
-- and the audit trail cannot say which account a code was meant for.
create unique index if not exists wa_user_recovery_phone_idx
  on wa_user_recovery (phone)
  where verified_at is not null;

comment on table wa_user_recovery is
  'Verified WhatsApp number per portal account, used only to deliver password-reset codes. Resetting a password never grants a session — two-factor is still required afterwards.';

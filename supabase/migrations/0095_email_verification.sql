-- 0095_email_verification.sql — prove an email address belongs to whoever typed it.
--
-- wa_users.email is the GLOBAL login identity: login resolves a member before
-- any tenant is known, deliberately, so the address is unique across the whole
-- platform. Signup proves the WhatsApp number — over the OTP service, with its
-- per-phone cooldown, daily cap and attempt limit — but takes the email at
-- face value.
--
-- With public signup open, that lets anyone permanently claim any address on
-- the platform, and the real owner of it could never use the product. It costs
-- an attacker one WhatsApp number to deny an address forever.
--
-- Null means "claimed but never proved", exactly as 0081 uses it for recovery
-- phones. Existing rows are left null rather than back-filled as verified:
-- every one of them was created by an admin who typed the address in, which is
-- a different kind of assurance, and marking them verified would be recording
-- a proof that never happened.

alter table wa_users add column if not exists email_verified_at timestamptz;

comment on column wa_users.email_verified_at is
  'When the address was proved by clicking a signed link. Null = claimed but never proved.';

-- The owner board asks "which accounts never proved their address?", which is
-- a small set against a table scanned by email everywhere else.
create index if not exists wa_users_unverified_idx
  on wa_users (created_at) where email_verified_at is null;

-- Who put this recovery number here.
--
-- Without this, "forgotten password" could not help the only people who ever
-- need it. A reset code went only to a VERIFIED number; verifying one means
-- signing in; and somebody who has forgotten their password cannot sign in. The
-- feature worked for everybody except its entire audience.
--
-- The way out is a distinction the first version collapsed:
--
--   set_by = 'self'  — claimed from inside a session for that account. Must
--     stay inert until proved, because a stolen session could otherwise point
--     recovery at the thief's own handset and keep the account after the
--     password was changed.
--
--   set_by = 'admin' — typed by an admin for somebody else, from an
--     authenticated admin session. That carries the admin's trust, and an admin
--     can already set a member's password outright, so a code going to a number
--     they entered grants nothing they did not already have. Usable for a reset
--     straight away.
--
-- An admin-set number becomes properly verified the first time a reset code
-- sent to it is actually used: at that moment the handset has demonstrably
-- received it, which is the same proof the enrolment flow asks for.
--
-- Defaults to 'self' so every row that already exists stays inert. A number an
-- admin means to be usable is re-saved on the member, which marks it.

alter table wa_user_recovery
  add column if not exists set_by text not null default 'self'
  check (set_by in ('self', 'admin'));

comment on column wa_user_recovery.set_by is
  'self = claimed by the account holder, unusable until verified. admin = entered by an admin for this person, usable for a password reset immediately and verified on first use.';

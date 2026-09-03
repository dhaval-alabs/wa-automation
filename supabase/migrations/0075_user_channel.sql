-- 0075_user_channel.sql — which NUMBER belongs to which team member.
--
-- 0073 answered "which team works this number". This answers the finer
-- question the coexistence lines already imply: Pooja, Sabrish, Divesh and
-- Abhishek are one counsellor's personal line each, but that was convention —
-- nothing recorded it, so nothing could act on it.
--
-- A number is added WITHOUT an owner (connect / Add number / Embedded Signup
-- never ask), and a member is attached to one afterwards when the person is
-- added to the team. Nullable in both directions on purpose:
--   * a shared line (Organic, PPC SM, an API number) has no owner and never will
--   * a member who does not work a line of their own (an ops coordinator, an
--     admin) has no number
--
-- ON DELETE SET NULL, not CASCADE: removing a number must never delete the
-- person who was working it.

alter table wa_users add column if not exists channel_id uuid
  references wa_channels(id) on delete set null;

-- "Who owns this number" is the lookup the portal does most — a number row
-- showing its counsellor, and the inbox resolving a chat to a named person.
create index if not exists idx_wa_users_channel on wa_users(channel_id)
  where channel_id is not null;

comment on column wa_users.channel_id is
  'The number this member personally works (their coexistence line), or null for shared lines and staff without one. A number may in principle be listed against more than one member; the portal warns rather than blocking, because a genuine handover period needs both people on it.';

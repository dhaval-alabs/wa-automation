-- 0100_sequence_lanes.sql — file every drip journey under a team and an AIDA stage.
--
-- Marketing and Sales both run a full Attention → Interest → Desire → Action
-- funnel, on different audiences, in different voices. Until now a sequence
-- belonged to nobody: there was no way to say which team owns a journey, so
-- there was no way to show a counsellor only theirs, no way to pick the right
-- sending number, and no way to see that the Sales lane has no Desire journey
-- at all — which is exactly what the audit found.
--
-- `team` reuses the vocabulary 0073 already established on wa_channels and
-- wa_users rather than inventing a second one. The constraint accepts all four
-- values so the column means the same thing everywhere it appears, even though
-- the picker offers only marketing and sales: an api number has no human inbox
-- to run a funnel from, and ops journeys are a later question.
--
-- `aida_stage` is documentation the code reads back to the operator, not a
-- branch. Nothing in the engine behaves differently because a journey is
-- labelled `desire`. Its job is to make a missing rung visible on the list
-- screen, which is the one thing nobody could see before.
--
-- BOTH NULLABLE, deliberately. There is one sequence in production and it is a
-- test with neither. NOT NULL would force this migration to guess which lane a
-- sequence called "Cart Abandoned" that fires on the keyword "test" belongs to,
-- and a guess written into a constraint is indistinguishable afterwards from a
-- decision somebody made. Unfiled sequences read as "Unassigned" and behave
-- exactly as they do today — no lane check is applied to them.
--
-- Additive + idempotent.

alter table wa_sequences add column if not exists team text;
alter table wa_sequences drop constraint if exists wa_sequences_team_check;
alter table wa_sequences add constraint wa_sequences_team_check
  check (team is null or team in ('marketing', 'sales', 'ops', 'api'));

alter table wa_sequences add column if not exists aida_stage text;
alter table wa_sequences drop constraint if exists wa_sequences_aida_stage_check;
alter table wa_sequences add constraint wa_sequences_aida_stage_check
  check (aida_stage is null or aida_stage in ('attention', 'interest', 'desire', 'action', 'retention'));

comment on column wa_sequences.team is
  'Which lane owns this journey (0073 vocabulary). Null = unfiled: no lane check is applied and it behaves as it did before 0100.';
comment on column wa_sequences.aida_stage is
  'Which job in the funnel this journey does. Read back to the operator so a missing rung is visible; the engine never branches on it.';

-- The list screen groups by team, and the lane guard reads a sequence's team on
-- every enrolment.
create index if not exists wa_sequences_team_idx on wa_sequences (team) where team is not null;

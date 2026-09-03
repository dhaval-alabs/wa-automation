-- Team leads (0076).
--
-- 0014 fixed wa_users.role to ('admin','member'), which left no way to say
-- "runs the sales team but does not configure the platform". Admin meant
-- everything: every number, every setting, every token. So a team's manager had
-- to be given the whole system, or be given a member account and lose sight of
-- their own team.
--
-- 'lead' is that third rung. Scope-wise a lead is a member — teams.ts
-- visibleChannelIds sends anyone who is not an admin through the team lookup,
-- so a lead sees exactly their team's numbers — and the extra they get is the
-- Team progress view over those numbers.
--
-- A lead with no team would fall through to unrestricted, which is the one
-- combination that must never exist. The API rejects it (team/route.ts) and
-- the constraint below makes it unrepresentable.

alter table wa_users drop constraint if exists wa_users_role_check;
alter table wa_users add constraint wa_users_role_check
  check (role in ('admin', 'lead', 'member'));

alter table wa_users drop constraint if exists wa_users_lead_needs_team;
alter table wa_users add constraint wa_users_lead_needs_team
  check (role <> 'lead' or team is not null);

comment on column wa_users.role is
  'admin = super admin (every number, every setting); lead = runs one team (that team''s numbers + Team progress); member = works that team''s numbers.';

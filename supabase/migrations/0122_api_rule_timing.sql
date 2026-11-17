-- 0122_api_rule_timing.sql — API rules timed from a time in the event, and an
-- optional re-check before sending (apirules.ts: computeRuleSchedule,
-- sendTimeVerdict).
--
-- anchor_field      payload path holding a time, e.g. mc_session_at
-- anchor_direction  'before' | 'after' — the rule's delay is counted from that time
-- recheck_at_send   evaluate the rule's conditions again when the message comes due
--
-- Safe before deploy and after: saveRule writes these only when a rule uses
-- them, so rules keep saving while this is unapplied; a rule that uses them
-- needs it.

alter table wa_api_rules add column if not exists anchor_field text;
alter table wa_api_rules add column if not exists anchor_direction text;
alter table wa_api_rules add column if not exists recheck_at_send boolean not null default false;

do $$ begin
  alter table wa_api_rules add constraint wa_api_rules_anchor_direction_chk
    check (anchor_direction is null or anchor_direction in ('before', 'after'));
exception when duplicate_object then null; end $$;

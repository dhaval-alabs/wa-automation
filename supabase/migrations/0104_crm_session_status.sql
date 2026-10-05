-- A terminal state for a buffered CRM session whose lead no longer exists.
--
-- wa_crm_session rows are HELD, never deleted, on failure — that rule exists
-- because deleting them on 24 Aug 2026 threw away a day of real customer
-- messages when a LeadSquared activity type was deactivated (see
-- leadsquared-flush-never-drops.test.ts). Holding is right whenever a person
-- can eventually repair the CRM and the backlog drains.
--
-- It is wrong for a DELETED lead. On 5 Oct 2026 two rows for the office number
-- failed every tick with MXInvalidEntityReferenceException / "Lead not found";
-- Leads.GetById returned [] for both ProspectIDs and RetrieveLeadByPhoneNumber
-- found no lead for any candidate phone form. There was no config to fix and no
-- id to retry against, so the rows sat in the live queue permanently reddening
-- the CRM health bar — and "Retry now" clears `attempts`, so every click
-- restarted the backoff ramp and the same error returned.
--
-- 'discarded' ends that loop without deleting anything: the lines stay on the
-- row for inspection and flushCrmSessions prunes them after 14 days, exactly as
-- wa_crm_sync already does with its dead rows.
alter table wa_crm_session
  add column if not exists status text not null default 'pending';

-- Everything already buffered predates this column and is still owed to the CRM.
update wa_crm_session set status = 'pending' where status is null;

alter table wa_crm_session
  drop constraint if exists wa_crm_session_status_check;
alter table wa_crm_session
  add constraint wa_crm_session_status_check check (status in ('pending', 'discarded'));

-- The flush scans due PENDING rows every minute; discarded rows must never cost
-- anything again. Partial, because they are the only rows the scan wants.
create index if not exists wa_crm_session_pending_due_idx
  on wa_crm_session (last_message_at)
  where status = 'pending';

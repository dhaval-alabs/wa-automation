-- ── Broadcast batch analytics ────────────────────────────────────────────────
-- Per-campaign delivery numbers were only ever computed one campaign at a time,
-- with a separate COUNT per status (campaignFunnel = 5 queries). Showing rates
-- across a LIST of batches that way is 5 queries per row, so the batch view
-- aggregates in the database instead.
--
-- Failure reasons were written to wa_send_log.error_detail on every failure and
-- then never read by anything — you could see THAT 12 sends failed but never
-- WHY. The second view exposes that grouped.
--
-- Both are plain views over wa_send_log: no new storage, always consistent with
-- the log, and safe to re-run.

-- One row per campaign. "accepted" = Meta took the send (it may still fail
-- later); "delivered"/"read" are receipt-based and cumulative, matching how the
-- status column progresses sent → delivered → read.
create or replace view wa_campaign_delivery_stats as
select
  campaign_id,
  count(*)                                                        as logged,
  count(*) filter (where status <> 'skipped')                     as attempted,
  count(*) filter (where status in ('sent','delivered','read'))    as accepted,
  count(*) filter (where status in ('delivered','read'))           as delivered,
  count(*) filter (where status = 'read')                          as read,
  count(*) filter (where status = 'failed')                        as failed,
  count(*) filter (where status = 'skipped')                       as skipped,
  min(sent_at)                                                     as first_sent_at,
  max(sent_at)                                                     as last_sent_at
from wa_send_log
where campaign_id is not null
group by campaign_id;

comment on view wa_campaign_delivery_stats is
  'Per-campaign delivery rollup for the batch analytics view. attempted excludes opt-out skips; delivered/read are cumulative.';

-- Why sends failed, grouped, worst first. error_detail is Meta''s own wording
-- (or our API-time error), so it is shown as-is rather than bucketed into
-- categories we would have to guess at.
create or replace view wa_campaign_failure_reasons as
select
  campaign_id,
  coalesce(nullif(btrim(error_detail), ''), 'Unknown (no reason recorded)') as reason,
  count(*) as count
from wa_send_log
where status = 'failed' and campaign_id is not null
group by campaign_id, coalesce(nullif(btrim(error_detail), ''), 'Unknown (no reason recorded)');

comment on view wa_campaign_failure_reasons is
  'Failure reasons per campaign, from wa_send_log.error_detail. Feeds the batch view''s failure breakdown.';

-- The views scan by campaign_id + status; wsl_campaign_idx covers the first,
-- this covers the filtered counts and the failure grouping.
create index if not exists wsl_campaign_status_idx on wa_send_log (campaign_id, status);

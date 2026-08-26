-- 0072_atomic_queue_claim.sql — make claiming send-queue rows atomic, so
-- overlapping drains cannot send the same broadcast twice.
--
-- What went wrong: claimPending did a plain SELECT of status='pending' rows,
-- and a row only leaves 'pending' AFTER its whole chunk has been handed to
-- Meta. A bare read is therefore not a claim. Two schedulers drive this path
-- (Vercel Cron every minute plus the GitHub Actions pinger), so drains overlap
-- routinely — and every overlapping drain re-sent the same recipients. Result:
-- 1,739 duplicate marketing templates delivered to real phones across the
-- 12 and 13 August 2026 campaigns (670 people received 1,429 messages; 80 of
-- them got five copies each, one full WA_SEND_CHUNK).
--
-- Two layers now prevent it. The app claims with a conditional UPDATE, which is
-- safe on its own and needs no migration — so the fix is live on deploy. This
-- migration adds the stronger primitive, SELECT ... FOR UPDATE SKIP LOCKED,
-- which the app prefers when present: concurrent claimers skip locked rows
-- outright rather than contending for them, which matters as chunk size grows.
--
-- The marker is processed_at, deliberately the SAME column the app fallback
-- uses. Two different markers would let a row be claimed under one and
-- re-claimed under the other, which is the bug again wearing a hat.
--
-- Additive + idempotent.

-- Claim hot path: pending rows for one campaign, oldest first.
create index if not exists wsq_claim_idx on wa_send_queue (campaign_id, created_at) where status = 'pending';

-- A claim older than this is treated as abandoned (the drain timed out, was
-- redeployed, or crashed) and becomes claimable again, so no recipient is
-- stranded. Kept in step with CLAIM_TTL_MS in src/lib/store.ts.
create or replace function claim_send_queue(p_campaign uuid, p_limit int)
returns table (id uuid, phone text, recipient_name text)
language sql
as $$
  update wa_send_queue q
     set processed_at = now()
   where q.id in (
     select s.id
       from wa_send_queue s
      where s.campaign_id = p_campaign
        and s.status = 'pending'
        and (s.processed_at is null or s.processed_at < now() - interval '15 minutes')
      order by s.created_at
      limit p_limit
      for update skip locked
   )
  returning q.id, q.phone, q.recipient_name;
$$;

comment on function claim_send_queue(uuid, int) is
  'Atomically claims up to p_limit pending recipients of one campaign. Stamps processed_at while status stays pending; SKIP LOCKED means concurrent drains never claim the same row. Claims older than 15 minutes are reclaimable.';

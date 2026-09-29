-- 0101_sequence_reply_stop_and_window.sql — two rules the RNR follow-up needs,
-- and that every drip should have had.
--
-- ── stop_on_reply ───────────────────────────────────────────────────────────
--
-- Today only an `inactivity` sequence stops when the lead answers. Every other
-- kind "runs to completion as designed", which was a reasonable default when
-- the only drips were short and transactional. It is the wrong default for a
-- nurture: a lead taps "Yes, call me now" on day 2, a counsellor rings them,
-- and the drip carries on delivering "Not sure yet? See how we teach first" on
-- day 5 to somebody already in a conversation. That is the single worst thing
-- this engine can do, and it is currently the default for six of the seven
-- messages in the RNR brief.
--
-- DEFAULT TRUE, deliberately. Stopping when somebody replies is what an
-- operator assumes is already happening — nobody has ever asked for a drip
-- that talks over a live conversation. There is one sequence in production and
-- it is a keyword test, so the blast radius of changing the default is that
-- test. A sequence that genuinely must run to completion (an order-status
-- series, where the customer replying is irrelevant to whether the parcel
-- shipped) sets this to false and says so in the UI.
--
-- ── send_start_hour / send_end_hour ─────────────────────────────────────────
--
-- Steps fire purely on elapsed delay. A lead marked Not Reachable at 23:10
-- gets "greetings from AnalytixLabs" at 23:10 the following night. The brief
-- says 10 AM to 8 PM; sales say callbacks only happen 11 AM to 5 PM. Rather
-- than pick one, the window lives on the sequence so the argument is a setting
-- rather than a deploy.
--
-- NULL = no restriction, which is exactly today's behaviour, so nothing that
-- exists starts behaving differently. Hours are 0–23 in the deployment's local
-- reckoning; a half-open range [start, end) so 10–20 means the last send can
-- begin at 19:59 and never at 20:00.
--
-- A window is DEFERRED, never skipped. The step's turn comes at the next
-- opening rather than being dropped, because a message nobody sent is a lead
-- nobody contacted, and the existing "skip and advance" behaviour for closed
-- 24h windows already taught us how quiet that failure is.
--
-- Additive + idempotent.

alter table wa_sequences add column if not exists stop_on_reply boolean not null default true;

alter table wa_sequences add column if not exists send_start_hour smallint;
alter table wa_sequences add column if not exists send_end_hour smallint;

alter table wa_sequences drop constraint if exists wa_sequences_send_window_check;
alter table wa_sequences add constraint wa_sequences_send_window_check check (
  (send_start_hour is null and send_end_hour is null)
  or (
    send_start_hour between 0 and 23
    and send_end_hour between 1 and 24
    and send_start_hour < send_end_hour
  )
);

comment on column wa_sequences.stop_on_reply is
  'Stop this journey the moment the lead replies, taps a button, or a human takes the conversation. Default true; false only for series where a reply is irrelevant.';
comment on column wa_sequences.send_start_hour is
  'First hour a step may send (0-23, local). Null with send_end_hour = send at any hour, which is the pre-0101 behaviour.';
comment on column wa_sequences.send_end_hour is
  'Exclusive end hour (1-24, local). 10 and 20 means a step may start at 19:59 but never at 20:00. Steps outside the window are DEFERRED to the next opening, never dropped.';

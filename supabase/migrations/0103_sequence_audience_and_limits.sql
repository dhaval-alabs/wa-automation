-- 0103_sequence_audience_and_limits.sql — the four rules in the RNR brief that
-- the engine could not express, plus the flag its "wrong number" rule needs.
--
-- ── wa_sequence_steps.audience ──────────────────────────────────────────────
--
-- Three of the seven RNR messages are not for everyone:
--
--   R+5   Free masterclass   only leads not already registered
--   R+10  Results in numbers only programmes that carry those terms
--   R+15  Centre visit       only Bangalore/NCR, and never the online-only courses
--
-- Until now a step went to every enrolled lead, so the only way to express
-- this was three separate sequences — which would then each need their own
-- enrolment rule, their own stop rule and their own window, and would drift
-- apart the first time somebody edited one of them.
--
-- The rule is per STEP rather than per sequence because that is where the
-- brief puts it, and it is JSON rather than columns because the interesting
-- part is which CRM attribute to read, and that is their vocabulary, not
-- ours. seqaudience.ts is the only thing that interprets it.
--
-- NULL = everyone, so every step that exists today keeps behaving identically.
--
-- ── wa_sequences.skip_if_recent_reply_days ─────────────────────────────────
--
-- "Tapped A or B but still RNR → skip the sequence. Counsellor chats instead."
--
-- A lead who answered the counsellor's own message on day 1 or 2 is not
-- silent; they are simply not answering the PHONE. Dripping four weeks of
-- nurture at somebody already in a conversation is the exact failure
-- stop_on_reply exists to prevent — this closes the same hole one step
-- earlier, at enrolment, where the reply happened BEFORE the journey began
-- and so is invisible to a stop rule that only looks forward.
--
-- Days rather than a boolean because "has this lead ever written to us" is
-- the wrong question: an enquiry from four months ago is not a live
-- conversation. The RNR journey uses 3, which covers the two days of call
-- attempts and the day the stage changes.
--
-- NULL = off, which is every sequence that exists today.
--
-- ── wa_sequences.max_per_day ───────────────────────────────────────────────
--
-- "One message per day at most, and never the same one twice."
--
-- Steps are spaced by delay alone, so nothing stopped two of them landing in
-- the same afternoon once a deferral had shifted one — and a deferral is now
-- routine, because 0101's send window pushes every out-of-hours step to the
-- next opening, where it can meet the step that was already due there.
--
-- DEFERRED to the next day's opening, never dropped, for the same reason the
-- send window defers: an unsent nurture message is a lead nobody contacted.
--
-- NULL = no cap, which is every sequence that exists today.
--
-- ── contacts.wa_unreachable_at / _reason ───────────────────────────────────
--
-- "Number not on WhatsApp → flag as possible wrong number."
--
-- Meta answers a send to a number that has no WhatsApp account with error
-- 131026. Today that is recorded as last_error on one enrolment and nowhere
-- else, so the same dead number is retried by every future campaign and
-- nobody can list them to be re-checked by phone.
--
-- A timestamp rather than a boolean: knowing WHEN we learnt it is what makes
-- it safe to clear later — a number can gain a WhatsApp account after we
-- flagged it, and "flagged eight months ago" is a different fact from
-- "flagged this morning".
--
-- Additive + idempotent.

alter table wa_sequence_steps add column if not exists audience jsonb;

comment on column wa_sequence_steps.audience is
  'Who this step is for, as a rule object read by seqaudience.ts ({attrIn, attrNotIn, hasTag, lacksTag}). Null = everyone. A lead who does not match is SKIPPED and the journey advances; it is not stopped.';

alter table wa_sequences add column if not exists skip_if_recent_reply_days smallint;
alter table wa_sequences drop constraint if exists wa_sequences_skip_recent_reply_check;
alter table wa_sequences add constraint wa_sequences_skip_recent_reply_check
  check (skip_if_recent_reply_days is null or skip_if_recent_reply_days between 1 and 365);

comment on column wa_sequences.skip_if_recent_reply_days is
  'Refuse to enrol a lead who sent us anything in the last N days — they are mid-conversation, not silent. Null = off (every sequence before 0103).';

alter table wa_sequences add column if not exists max_per_day smallint;
alter table wa_sequences drop constraint if exists wa_sequences_max_per_day_check;
alter table wa_sequences add constraint wa_sequences_max_per_day_check
  check (max_per_day is null or max_per_day between 1 and 50);

comment on column wa_sequences.max_per_day is
  'Most automated messages this lead may receive in one local day, counted across every journey. A step over the cap is DEFERRED to the next day, never dropped. Null = no cap.';

alter table contacts add column if not exists wa_unreachable_at timestamptz;
alter table contacts add column if not exists wa_unreachable_reason text;

comment on column contacts.wa_unreachable_at is
  'When WhatsApp last told us this number has no account (Meta error 131026). Possible wrong number — worth a call. Cleared only by hand: a number can gain an account later, and we do not learn that from a send we never attempted.';
comment on column contacts.wa_unreachable_reason is
  'What Meta actually said, kept verbatim so a future code can be told apart from 131026 without guessing.';

-- Listing the flagged numbers for a re-check is the only query this column has.
create index if not exists contacts_wa_unreachable_idx
  on contacts (wa_unreachable_at) where wa_unreachable_at is not null;

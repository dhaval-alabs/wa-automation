-- 0136 — an RNR nudge is saved as its own kind of message, so Live Chat labels
-- it "RNR message" instead of "AI" (8 Dec 2026).
--
-- Until this runs, the app saves RNR nudges as 'bot' (store.ts appendConvMessage
-- retries on 23514), so nothing is lost before it is applied.
alter table wa_conv_messages drop constraint if exists wa_conv_messages_source_check;
alter table wa_conv_messages add constraint wa_conv_messages_source_check
  check (source in ('inbound', 'bot', 'agent', 'rnr'));

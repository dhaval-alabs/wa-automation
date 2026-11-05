-- Turning a chat's bot back on after the team has gone quiet (lib/botresume.ts).
--
-- A person replying turns the bot off for that chat, and until now only a
-- person pressing "Turn bot on" turned it back on. Chats handed to someone who
-- then went quiet stayed silent for good: a customer writing a week later got
-- no answer from anyone.
--
--   bot_off_at      when the bot was last turned off. The sweep waits until
--                   this AND the last message sent are older than the setting.
--   bot_resumed_at  when the sweep turned it back on. Until the customer writes
--                   again, a resumed bot only answers: AI follow-ups and
--                   inactivity drips leave the chat alone.
--
-- Safe to re-run.

alter table wa_conversations add column if not exists bot_off_at timestamptz;
alter table wa_conversations add column if not exists bot_resumed_at timestamptz;

-- Chats whose bot is already off: date it from the last thing that happened in
-- the chat, so the sweep treats them like any other quiet chat.
update wa_conversations
   set bot_off_at = coalesce(last_outbound_at, last_inbound_at, created_at)
 where bot_enabled = false and bot_off_at is null;

-- The sweep reads only chats with the bot off, oldest first.
create index if not exists wa_conversations_bot_off_idx
  on wa_conversations (tenant_id, bot_off_at) where bot_enabled = false;

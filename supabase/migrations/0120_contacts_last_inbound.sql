-- "Messaged us" on the Contacts screen, without the 1,000-person ceiling.
--
-- When somebody last wrote lives on wa_conversations, so the Contacts filter
-- had to read the matching conversations first and pass their numbers to the
-- contacts query. One read returns at most 1,000 rows, so the filter showed at
-- most 1,000 people however many had written.
--
-- This keeps the same fact on the contact itself:
--   contacts.last_inbound_at   when this person last messaged us (WhatsApp)
-- kept up to date by a trigger on wa_conversations, so the filter becomes a
-- plain, paged query on contacts. The portal uses the column when it exists
-- and falls back to the old behaviour when it does not.
--
-- Safe to re-run.

alter table contacts add column if not exists last_inbound_at timestamptz;

create index if not exists contacts_last_inbound_idx
  on contacts (tenant_id, last_inbound_at desc) where last_inbound_at is not null;

-- People are matched on the last ten digits: the same person is stored with
-- and without the country code in different places.
create index if not exists contacts_phone_last10_idx
  on contacts (tenant_id, right(phone, 10));

-- Fill it in for everybody who has already written.
update contacts c
   set last_inbound_at = v.at
  from (
    select tenant_id,
           right(regexp_replace(phone, '\D', '', 'g'), 10) as k,
           max(last_inbound_at) as at
      from wa_conversations
     where last_inbound_at is not null
       and coalesce(platform, 'whatsapp') = 'whatsapp'
       and phone ~ '^\+?[0-9]{10,15}$'
     group by 1, 2
  ) v
 where c.tenant_id = v.tenant_id
   and right(c.phone, 10) = v.k
   and (c.last_inbound_at is null or c.last_inbound_at < v.at);

-- Keep it current. Only ever moves forward, and only for WhatsApp numbers
-- (an Instagram or web-chat id is not a phone and must not match one).
create or replace function contacts_touch_last_inbound() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.last_inbound_at is not null
     and coalesce(new.platform, 'whatsapp') = 'whatsapp'
     and new.phone ~ '^\+?[0-9]{10,15}$'
     and (tg_op = 'INSERT' or new.last_inbound_at is distinct from old.last_inbound_at) then
    update contacts
       set last_inbound_at = new.last_inbound_at
     where tenant_id = new.tenant_id
       and right(phone, 10) = right(regexp_replace(new.phone, '\D', '', 'g'), 10)
       and (last_inbound_at is null or last_inbound_at < new.last_inbound_at);
  end if;
  return new;
end $$;

drop trigger if exists wa_conversations_touch_contact on wa_conversations;
create trigger wa_conversations_touch_contact
  after insert or update of last_inbound_at on wa_conversations
  for each row execute function contacts_touch_last_inbound();

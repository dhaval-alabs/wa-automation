-- One Facebook Page, one Messenger channel — across every business.
--
-- Inbound Messenger events are routed by the Page id Meta puts in entry.id
-- (channels.ts getChannelByPageId, .maybeSingle()). Two messenger rows for one
-- Page made that lookup error, so every DM to the Page matched nothing; and
-- when the two rows belonged to different businesses, the connect flow had
-- already overwritten one business's row with the other's token.
--
-- The app now refuses a Page another workspace holds (channels.ts
-- claimForConnect). This is the database half, so a race between two connects,
-- or any future code path, cannot create the duplicate either.
--
-- Global, not per tenant, for the same reason as phone_number_id and
-- ig_user_id (0019, 0087): a Page id is Meta's identifier and already unique
-- across all of Meta. Scoped to kind='messenger' because an Instagram channel
-- may record its linked Page in the same column.
--
-- ── Safe on a database that already has duplicates ─────────────────────────
--
-- `create unique index` fails outright on existing duplicates, which would
-- stop the whole migration run. So the index is created only when there are
-- none; otherwise the duplicates are listed in a NOTICE (ids and businesses,
-- no tokens) and nothing changes. Resolve them by hand — keep the row whose
-- business really owns the Page, delete the rest — and run this file again.
-- Idempotent: re-running after the index exists does nothing.

do $$
declare
  dupes text;
begin
  if to_regclass('public.wa_channels') is null then
    raise notice '0133: wa_channels does not exist — nothing to do';
    return;
  end if;

  if to_regclass('public.wa_channels_messenger_page_uq') is not null then
    raise notice '0133: wa_channels_messenger_page_uq already exists';
    return;
  end if;

  select string_agg(format('page %s → channels %s (businesses %s)', page_id, ids, tenants), '; ')
    into dupes
    from (
      select page_id,
             string_agg(id::text, ',' order by created_at) as ids,
             string_agg(distinct tenant_id::text, ',') as tenants
        from wa_channels
       where kind = 'messenger' and page_id is not null
       group by page_id
      having count(*) > 1
    ) d;

  if dupes is not null then
    raise notice '0133: NOT creating the unique index — duplicate Messenger Page rows exist: %', dupes;
    return;
  end if;

  create unique index wa_channels_messenger_page_uq
    on wa_channels (page_id)
    where kind = 'messenger' and page_id is not null;
  raise notice '0133: created wa_channels_messenger_page_uq';
end $$;

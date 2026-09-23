-- 0099_hot_path_indexes.sql — index the columns the hot queries actually filter
-- on, and stop a campaign delete from destroying the record of what was sent.
--
-- ── Where this came from ────────────────────────────────────────────────────
--
-- A data-engineering review recommended a read replica, a CDC pipeline and a
-- columnar warehouse to relieve "OLTP/OLAP contention". Before any of that is
-- worth buying, the queries doing the contending should use an index. Three of
-- them do not.
--
-- ── 1. wa_send_log has no index on sent_at, and three queries range over it ─
--
--   dailySentCount()        gte(sent_at, midnight) + status in (…), count exact.
--                           Runs on the broadcast path, so the cost is paid
--                           before every campaign and grows with the table.
--
--   analytics (store.ts)    gte(sent_at, since) ordered by sent_at desc, id
--                           desc, paged to a 50,000-row cap. No index means a
--                           full scan AND an external sort, and the cap is
--                           reached sooner than it should be.
--
--   sendgap countBroadcasts in(campaign_id, …) + a sent_at window. The
--                           campaign index carries it today; the composite
--                           below serves it better.
--
-- The three existing indexes are all on campaign_id or meta_message_id. Those
-- serve the per-campaign report and the delivery-receipt update, and neither
-- helps a date range.
--
-- ── 2. wa_send_log has no index on phone, and the contact views filter on it ─
--
-- /api/admin/contacts/profile and /contacts/brief both run
-- `.eq("phone", …).order("sent_at", desc).limit(15)`. That is a sequential
-- scan of the whole send log every time somebody opens a contact — the most
-- ordinary action in the product, against the table that grows fastest.
--
-- ── Why these lead with tenant_id ───────────────────────────────────────────
--
-- 0085's policies add `tenant_id = current_tenant()` to every query, and
-- current_tenant() is STABLE, so the planner folds it to a constant and can
-- use it as an index prefix. Leading with it therefore costs nothing today —
-- with one tenant the second column does all the work — and means these
-- indexes keep working when the predicate starts being selective.
--
-- ── Why not an index on tenant_id for all 50 tables ─────────────────────────
--
-- 0083 added tenant_id to fifty-odd tables and indexed none of them, which
-- looks like a glaring omission and mostly is not one YET. With a single
-- tenant the column has one distinct value, so the planner would correctly
-- refuse to use such an index and every insert would pay to maintain it for
-- nothing. The composites here are different: their second and third columns
-- are selective today.
--
-- Two things will make the bare tenant_id indexes worth adding, and both are
-- foreseeable rather than hypothetical:
--
--   • a second live tenant, when the RLS predicate starts discriminating;
--   • tenant deletion at any size, because tenant_id is a foreign key with ON
--     DELETE CASCADE and an unindexed FK makes Postgres scan every child table
--     to enforce it — mindbird_purge_tenant (0096) would crawl.
--
-- Left for then, deliberately, rather than paying the write cost now for a
-- benefit that does not exist yet.

-- ── The indexes ─────────────────────────────────────────────────────────────

-- Date ranges: dailySentCount, the analytics chart, the send-gap window.
create index if not exists wsl_tenant_sent_idx
  on wa_send_log (tenant_id, sent_at desc);

-- "What have we sent this person?" — the contact profile and brief.
create index if not exists wsl_tenant_phone_sent_idx
  on wa_send_log (tenant_id, phone, sent_at desc);

-- The conversation list orders by recency within a tenant. The existing
-- wa_cm_conv_idx (conversation_id, created_at) serves reading ONE thread; this
-- serves ranging across them.
create index if not exists wcm_tenant_created_idx
  on wa_conv_messages (tenant_id, created_at desc);

-- ── Deleting a campaign must not delete the evidence ────────────────────────
--
-- wa_send_log.campaign_id and wa_links.campaign_id are ON DELETE CASCADE, so
-- removing one campaign row takes with it every record of who was messaged,
-- when, whether it was delivered, whether it failed and why — and every click.
--
-- For a messaging business that is not an analytics inconvenience. It is the
-- proof of what was sent: the answer to a Meta quality review, to a recipient
-- who says they never consented, and to a customer disputing an invoice on a
-- per-message plan. It cannot be reconstructed from anywhere else.
--
-- Nothing in the application deletes a campaign today — there is no
-- deleteCampaign and no .delete() on wa_campaigns — so this is a trap rather
-- than a live bug. That is exactly why it is worth defusing now: the person who
-- eventually adds a delete button will be thinking about the campaign list, not
-- about three years of delivery receipts, and the schema will not warn them.
-- One hand-written DELETE in the SQL editor does the same thing just as
-- quietly.
--
-- SET NULL rather than RESTRICT. RESTRICT would refuse the delete, which reads
-- as the safer choice until it collides with mindbird_purge_tenant (0096),
-- whose whole job is to remove a departed customer's data and which walks the
-- tables in information_schema order. Blocking a purge halfway through is a
-- worse failure than an orphaned log row, and the purge deletes wa_send_log
-- itself anyway. With SET NULL the history survives a campaign delete, and a
-- deliberate tenant purge still removes everything.
--
-- The campaign LINK is lost, not the record: who, when and what happened all
-- remain. Keeping the association through a delete needs a soft-delete on
-- wa_campaigns, which is the right answer the day a delete button exists and is
-- not worth inventing for a button nobody has asked for.

-- Found in the catalogue rather than named literally. `drop constraint if
-- exists <guessed name>` is the version of this that fails open: if the
-- constraint is called something else, the drop matches nothing, the add
-- succeeds under the new name, and the table quietly ends up with BOTH — the
-- original CASCADE still armed and the migration reporting success.
do $$
declare
  tbl text;
  conname_found text;
begin
  foreach tbl in array array['wa_send_log', 'wa_links'] loop
    if to_regclass(tbl) is null then
      raise notice 'skipping %, table absent', tbl;
      continue;
    end if;

    -- The FK on this table's campaign_id, whatever it is called.
    select con.conname into conname_found
      from pg_constraint con
      join pg_class rel on rel.oid = con.conrelid
      join pg_attribute att on att.attrelid = con.conrelid and att.attnum = con.conkey[1]
     where con.contype = 'f'
       and rel.relname = tbl
       and att.attname = 'campaign_id'
       and array_length(con.conkey, 1) = 1
     limit 1;

    if conname_found is null then
      raise notice 'no campaign_id foreign key on % — nothing to change', tbl;
      continue;
    end if;

    execute format('alter table %I drop constraint %I', tbl, conname_found);
    execute format(
      'alter table %I add constraint %I foreign key (campaign_id) '
      'references wa_campaigns(id) on delete set null',
      tbl, conname_found);
    raise notice 'campaign delete no longer destroys %: % is now ON DELETE SET NULL', tbl, conname_found;
  end loop;
end $$;

-- wa_send_queue and wa_scheduled_sends keep their CASCADE, and should: both
-- hold PENDING work, and pending work for a campaign that no longer exists is
-- not history worth keeping — it is a queue that would try to send.

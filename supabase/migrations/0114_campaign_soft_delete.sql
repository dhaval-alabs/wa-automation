-- Deleting a campaign hides it; it never erases what was sent.
--
-- History had no way to remove a campaign, so test sends (hello_world to one
-- number, image_test, testing_*) sat between the real broadcasts forever. The
-- delete button this adds sets deleted_at; History, the dashboard's recent
-- campaigns and its campaign count leave the row out from then on.
--
-- A soft delete, as 0099 said the day a delete button exists should be:
-- wa_send_log and wa_links hang off the campaign, and they are the record of
-- who was messaged, when, whether it arrived and what was clicked. A real
-- DELETE would orphan them (SET NULL since 0099) and lose which campaign they
-- belonged to; this keeps every link. Delivery totals and contact timelines do
-- not change, because the messages were really sent.
--
-- Undo for one campaign:  update wa_campaigns set deleted_at = null where id = '<id>';
--
-- null = shown, which is every campaign before this column. Safe to re-run.
alter table wa_campaigns add column if not exists deleted_at timestamptz;

comment on column wa_campaigns.deleted_at is
  'When the campaign was deleted from History. Hidden, not erased: its send log and links are kept. null = shown.';

-- Each queued recipient's own template values.
--
-- A broadcast filled its template once for everyone (only {name} was swapped
-- per person). Fee reminders need each student's own amount, Installment ID
-- and due date in ONE broadcast, so a sheet sync is a single entry in History
-- with every student's row under it.
--
-- null = use the campaign's variables, which is every broadcast sent before
-- this column existed and every broadcast that does not ask for it. The claim
-- function (0072) is deliberately untouched: the drain reads this column for
-- the rows it has just claimed.
alter table wa_send_queue add column if not exists variables jsonb;

comment on column wa_send_queue.variables is
  'This recipient''s own template body values (array of text). null = the campaign''s variables.';

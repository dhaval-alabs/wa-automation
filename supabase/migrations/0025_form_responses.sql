-- 0025_form_responses.sql — track WhatsApp form lifecycle (sent → submitted /
-- abandoned) so submissions are visible in a Responses view and the chat can
-- show whether the user completed or dropped the form.
create table if not exists wa_form_responses (
  id              uuid primary key default gen_random_uuid(),
  conversation_id uuid,
  phone           text,
  form_id         text,
  status          text not null default 'sent' check (status in ('sent','submitted','abandoned')),
  data            jsonb,
  sent_at         timestamptz not null default now(),
  submitted_at    timestamptz
);
create index if not exists wa_form_responses_conv_idx on wa_form_responses(conversation_id);
create index if not exists wa_form_responses_status_idx on wa_form_responses(status);

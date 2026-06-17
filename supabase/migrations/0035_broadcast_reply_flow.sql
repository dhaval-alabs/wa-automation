-- Broadcast → flow link ("bot on broadcast").
-- A campaign can name a flow that starts when a recipient replies. When a
-- broadcast message is delivered, each recipient is "armed": their next inbound
-- message starts that flow (regardless of trigger keyword), consumed once.

alter table wa_campaigns add column if not exists reply_flow_id uuid;

create table if not exists wa_flow_arms (
  phone       text primary key,        -- last-10 digits of the recipient
  flow_id     uuid not null,
  campaign_id uuid,
  expires_at  timestamptz not null,
  created_at  timestamptz not null default now()
);

create index if not exists wa_flow_arms_expires_idx on wa_flow_arms (expires_at);

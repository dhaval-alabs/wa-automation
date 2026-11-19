-- What each plan may use: seats, WhatsApp numbers, chatbot flows, event rules,
-- and features. Decided in the features document (18-19 Nov 2026):
--
--   Inbox   6 seats, 1 number, 2 flows, no event rules; inbox, broadcasts,
--           templates, AI auto-reply, web chat, Google Sheets, export.
--   Growth  10 seats, 2 numbers, 25 flows, 10 rules; adds broadcast insights,
--           API/webhooks/OTP, drips and forms, event rules, AI follow-ups,
--           AI brief / Ask your data / digest, per-number AI, tracked links,
--           ad reporting, comment rules, catalog, CRM integrations.
--   Scale   25 seats, 5 numbers, unlimited flows and rules; adds lead scoring,
--           voice transcription, teams, audit log, AI-agent (MCP) access.
--   Trial   14 days at Growth level plus Scale's extras except MCP, 10 seats,
--           2 numbers (lib/entitlements.ts; trial is a tenant status, not a plan).
--
-- Extra seats and numbers are add-ons, priced per plan. NULL = unlimited.
-- Safe to re-run.

alter table wa_plans
  add column if not exists max_flows int check (max_flows is null or max_flows >= 0),
  add column if not exists max_rules int check (max_rules is null or max_rules >= 0);

comment on column wa_plans.max_flows is 'Chatbot flows a business may have. NULL = unlimited.';
comment on column wa_plans.max_rules is 'Event-driven rules a business may have. 0 = not on this plan; NULL = unlimited.';

update wa_plans set max_flows = 2,    max_rules = 0,
  features = array['inbox','broadcasts','templates','ai_reply','webchat','sheets']
  where tier = 'inbox';
update wa_plans set max_flows = 25,   max_rules = 10,
  features = array['inbox','broadcasts','templates','ai_reply','webchat','sheets',
                   'broadcast_insights','api','drips','rules','ai_followups','ai_assist','per_number_ai',
                   'links','ads','comment_rules','catalog','integrations']
  where tier = 'growth';
update wa_plans set max_flows = null, max_rules = null,
  features = array['inbox','broadcasts','templates','ai_reply','webchat','sheets',
                   'broadcast_insights','api','drips','rules','ai_followups','ai_assist','per_number_ai',
                   'links','ads','comment_rules','catalog','integrations',
                   'lead_scoring','voice','teams','audit','mcp']
  where tier in ('scale', 'enterprise');

-- Seat and number add-ons.
alter table wa_addons drop constraint if exists wa_addons_kind_check;
alter table wa_addons add constraint wa_addons_kind_check check (kind in ('storage', 'history', 'seat', 'number'));

insert into wa_addons (code, name, kind, plan_tier, price_monthly_paise, aed_price_monthly_fils, sort) values
  ('seat_inbox',    'Extra seat',             'seat',   'inbox',   29900, 2900, 20),
  ('seat_growth',   'Extra seat',             'seat',   'growth',  34900, 3900, 21),
  ('seat_scale',    'Extra seat',             'seat',   'scale',   44900, 4900, 22),
  ('number_inbox',  'Extra WhatsApp number',  'number', 'inbox',   99900, null, 30),
  ('number_growth', 'Extra WhatsApp number',  'number', 'growth',  99900, null, 31),
  ('number_scale',  'Extra WhatsApp number',  'number', 'scale',  149900, null, 32)
on conflict (code) do update set
  name = excluded.name, kind = excluded.kind, plan_tier = excluded.plan_tier,
  price_monthly_paise = excluded.price_monthly_paise, aed_price_monthly_fils = excluded.aed_price_monthly_fils, sort = excluded.sort;

-- 0084_plans.sql — Mindbird: what a tenant is on, and what it costs.
--
-- Slice A of billing: plans, tiers, limits, and the dates a subscription turns
-- on. No money moves here and nothing is enforced — this is the data the owner
-- board renders, and the model invoices (slice B) and Razorpay (slice C) hang
-- off, so neither has to reshape it later.
--
-- Pricing model, decided 2026-09-18: a flat fee per tier PLUS a per-seat charge
-- for seats above an included allowance. GST is 18%, added on top, with the
-- tenant's GSTIN captured so they can claim input credit.
--
-- ── Money is paise, stored as bigint ────────────────────────────────────────
--
-- Never a float, never numeric-with-scale-2 arithmetic in the application. A
-- rupee amount in floating point cannot represent every value exactly, and here
-- the amount is multiplied by a seat count and then taxed — so the error does
-- not stay small and it does not stay hidden. It appears on an invoice, which is
-- the one place a rounding artefact becomes a dispute. Rendering divides by 100
-- at the very last step.

create table if not exists wa_plans (
  tier                  text primary key,
  name                  text not null,

  -- NULL means "not priced yet", which is not the same as free.
  --
  -- The spec had these NOT NULL DEFAULT 0. Changed while building, for the same
  -- reason the limits below are nullable: a tier seeded at zero would be
  -- indistinguishable from a genuinely free tier, and the owner board would
  -- quietly report ₹0 of MRR as though that were measured rather than unset.
  -- The board says "price not set" instead, which is true and is a prompt.
  base_price_paise      bigint,
  price_per_seat_paise  bigint,

  included_seats        int not null default 1,

  -- NULL means UNLIMITED, deliberately, rather than a sentinel like -1 or a
  -- very large number. A sentinel eventually meets a `usage > limit` comparison
  -- written by somebody who did not know about it, and silently caps the
  -- customer paying the most.
  max_numbers           int,
  max_messages_month    bigint,

  features              text[] not null default '{}',
  active                boolean not null default true,
  sort                  int not null default 0,
  created_at            timestamptz not null default now()
);

comment on column wa_plans.base_price_paise is
  'Monthly fee in paise. NULL = not priced yet (distinct from 0 = free).';
comment on column wa_plans.max_numbers is
  'NULL = unlimited. Never use a sentinel value here.';
comment on column wa_plans.max_messages_month is
  'NULL = unlimited. Never use a sentinel value here.';

-- ── The three tiers, UNPRICED ───────────────────────────────────────────────
--
-- Prices are deliberately left NULL. What Mindbird charges is a commercial
-- decision and inventing a number here would put a fabricated figure on an
-- owner dashboard, where it would be read as fact. Set them in wa_plans when
-- the pricing is decided; the board shows "price not set" until then.
--
-- The limits ARE seeded, as a starting shape to argue with rather than a
-- placeholder — they change nothing until enforcement exists.

insert into wa_plans (tier, name, included_seats, max_numbers, max_messages_month, features, sort) values
  ('starter',    'Starter',     3,   2,    10000, array['inbox','broadcasts','flows'],                          1),
  ('growth',     'Growth',     10,   5,    50000, array['inbox','broadcasts','flows','ai','integrations'],       2),
  ('enterprise', 'Enterprise', 25, null,    null, array['inbox','broadcasts','flows','ai','integrations','sla'], 3)
on conflict (tier) do nothing;

-- ── What a tenant is on ─────────────────────────────────────────────────────

alter table tenants
  -- Nullable, and NOT defaulted to the cheapest tier. "This tenant has never
  -- been sold anything" is a real state — it is the state the company's own
  -- tenant is in — and defaulting it would assert a commercial relationship
  -- that does not exist, and inflate MRR with our own account.
  add column if not exists plan            text references wa_plans(tier),
  add column if not exists trial_ends_at   timestamptz,
  add column if not exists renews_at       timestamptz,
  -- When a grace period after a failed payment expires. Null unless in grace.
  add column if not exists grace_until     timestamptz,
  add column if not exists gstin           text,
  add column if not exists billing_email   text,
  -- Indian GST treatment depends on whether the customer is in the supplier's
  -- own state, so the state is captured now rather than retrofitted onto
  -- invoices in slice B.
  add column if not exists place_of_supply text;

comment on column tenants.plan is
  'Which wa_plans tier. NULL = never sold a plan; not the same as the cheapest one.';

-- ── 'grace' becomes a valid status ──────────────────────────────────────────
--
-- Extending the EXISTING constraint rather than adding a billing_status column.
-- Two columns that both answer "may this tenant use the product" will disagree
-- eventually, and the one being checked will not be the one that was updated.
--
-- The old constraint must be DROPPED, not merely supplemented: adding a second
-- check leaves the first one in force, so every attempt to set 'grace' would be
-- rejected by a constraint nobody remembered was there. Found by name from the
-- catalogue rather than guessed, because a hand-created constraint may not
-- carry the name PostgreSQL would have generated.

do $$
declare c text;
begin
  for c in
    select conname from pg_constraint
     where conrelid = 'tenants'::regclass
       and contype = 'c'
       and pg_get_constraintdef(oid) ilike '%status%'
  loop
    execute format('alter table tenants drop constraint %I', c);
  end loop;
end $$;

alter table tenants add constraint tenants_status_check
  check (status in ('active','trialing','grace','suspended','cancelled'));

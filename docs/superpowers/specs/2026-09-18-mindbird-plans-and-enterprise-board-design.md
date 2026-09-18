# Mindbird — plans, tiers, and the enterprise owner board

**Date:** 2026-09-18
**Repo:** wa-broadcaster (Mindbird)
**Status:** design pending review
**Follows:** phase 0 (`0083_tenants.sql`), phase 1 (`250f1ea`), owner board (`3119e2d`)

## Decisions taken

Recorded because they shape the schema and are not mine to change:

- **Pricing:** flat fee per tier **plus** a per-seat charge above an included
  allowance.
- **GST:** prices exclusive, 18% added at invoice, the tenant's GSTIN captured
  so they can claim input credit.
- **Failed payment:** a grace period during which everything keeps working,
  then suspension of sending with data left intact.

## Why this is three slices, not one

"Full billing" cannot be reviewed as a single change, and the last of it moves
real money.

- **A — plans, tiers, limits and the board.** No money moves. This is the view
  that was actually asked for.
- **B — billing records.** Invoices, GST lines, payment status, dunning state.
  Records and lifecycle, no gateway.
- **C — Razorpay.** Keys, checkout, webhooks, reconciliation.

This spec covers **A**. It establishes the data model B and C hang off, so
neither needs to reshape it later.

## Provenance

`alabs-connect-saas` already implements Razorpay, GST and invoices. That is the
user's personal repository; Mindbird is company work. This is built fresh rather
than copied across, so the two do not tangle. Raised and settled on 2026-09-17.

## A1 — Schema

### `wa_plans`

```sql
create table if not exists wa_plans (
  tier                  text primary key,
  name                  text not null,
  base_price_paise      bigint not null default 0,
  price_per_seat_paise  bigint not null default 0,
  included_seats        int    not null default 1,
  max_numbers           int,
  max_messages_month    bigint,
  features              text[] not null default '{}',
  active                boolean not null default true,
  sort                  int not null default 0,
  created_at            timestamptz not null default now()
);
```

**Money is stored in paise as `bigint`, never as a float or a numeric.** A
rupee amount in floating point cannot represent every value exactly, and
rounding error in a price that is multiplied by a seat count and then taxed is
a defect that appears on an invoice. Rendering divides by 100 at the last
moment.

`max_numbers` and `max_messages_month` are **nullable, meaning unlimited**. A
sentinel like `-1` or a very large number would eventually be compared with `<`
somewhere and silently cap an enterprise tenant.

### `tenants` additions

```sql
alter table tenants
  add column if not exists plan            text references wa_plans(tier),
  add column if not exists trial_ends_at   timestamptz,
  add column if not exists renews_at       timestamptz,
  add column if not exists grace_until     timestamptz,
  add column if not exists gstin           text,
  add column if not exists billing_email   text,
  add column if not exists place_of_supply text;
```

`plan` is nullable rather than defaulted. A tenant with no plan is a real state
— the company's own tenant has never been sold anything — and defaulting it to
`starter` would assert a commercial relationship that does not exist. The board
renders that as "no plan", not as the cheapest one.

`place_of_supply` is a state code, needed because Indian GST treatment depends
on whether the customer is in the same state as the supplier. Captured now
rather than retrofitted onto invoices in slice B.

### The `status` constraint gains `grace`

```sql
alter table tenants drop constraint if exists tenants_status_check;
alter table tenants add constraint tenants_status_check
  check (status in ('active','trialing','grace','suspended','cancelled'));
```

Extending the existing column rather than adding a parallel `billing_status`.
Two columns that both answer "may this tenant use the product" will disagree,
and the one that is checked will not be the one that was updated.

### No `seats_purchased`

Seats are **counted, not purchased**: the live count of active `wa_users` rows
for the tenant. A purchased-seat column would need a pro-rata rule for
mid-cycle changes before it meant anything, and that rule belongs with
invoicing in slice B. Until then a second column would be a number nothing
maintains.

## A1 — What the board shows

Per tenant, added to the existing card:

- tier badge, or "no plan"
- **seats** — active members against `included_seats`, with the per-seat cost of
  the excess
- **numbers** — active channels against `max_numbers`
- **messages** — 30-day count against `max_messages_month`
- **monthly estimate** — `base_price + (excess_seats × price_per_seat)`, plus
  18% GST shown separately
- trial end, renewal date, or grace expiry, whichever applies
- a flag on any limit exceeded

Platform totals above:

- **MRR estimate** — summed across tenants with a plan
- tenants by tier
- trials ending within 7 days
- tenants in grace

**Estimate, and labelled as such.** Nothing has been invoiced yet, seat counts
move daily, and a number presented as revenue that no one has paid is worse
than no number. Slice B replaces the estimate with invoiced amounts.

## A1 — Limits are displayed, not enforced

This slice shows usage against limits and blocks nothing.

Enforcement is a separate decision with a wider blast radius, and it would land
on a codebase where 474 of 476 query call sites are not yet tenant-scoped —
`resolveDailyCap()` in `quota.ts` is global, so a per-tenant send limit has
nothing correct to enforce against yet. Enforcement belongs after phase 2, and
behind a kill-switch that ships off, so it can be turned on deliberately rather
than discovered in production.

## A2 — The four remaining health alerts

The request also asked for complete portal health. These need no new schema:

| Alert | Source | Fires when |
|---|---|---|
| send failures | `wa_send_log.status='failed'` + `error_detail` | any in 24h, grouped by reason |
| dead CRM syncs | `wa_crm_sync.status='dead'` + `last_error` | any, with the error text |
| stuck escalations | `wa_conversations.escalated_at` | open and older than 4h |
| silent channels | `wa_channels` + `max(last_message_at)` | active, no traffic in 7 days |

Grouped by `error_detail` because the reasons are not interchangeable: a 131049
marketing cap is Meta pacing you and needs no action, a rejected template needs
a fix. A single "14 failed" flattens that into noise.

Read with PostgREST head counts, consistent with `ownerstats.ts`, for the same
reason: every response is capped at 1000 rows, so counting a fetched array
reports 1000 for a busy tenant and reports it confidently.

## Testing

- **Money arithmetic in paise.** A tier at ₹4,999 with 3 excess seats at ₹499
  and 18% GST produces an exact expected integer. Property: no computation
  passes through a float.
- **Unlimited is unlimited.** A null `max_numbers` never reads as exceeded;
  mutation-tested by replacing null handling with a `0` default, which must fail.
- **No plan is not the cheapest plan.** A tenant with `plan = null` renders as
  "no plan" and contributes nothing to MRR.
- **Seat counting matches the team screen**, so the board and Settings cannot
  disagree about how many people a tenant has.
- **Grace is a usable state.** A tenant in `grace` is not suspended, and the
  constraint accepts the value — a migration that forgot the constraint would
  reject every grace transition at runtime.
- **Limit flags at and either side of each boundary.**
- **Alert thresholds** at 4h escalations, 7-day silence, the 24h windows.
- **Owner gating** on any new route, enforced by the existing
  `owner-routes-gated.test.ts`, which reads routes off disk.

## Order

1. Migration `0084` — `wa_plans`, the `tenants` columns, the `status` constraint
2. Seed the three tiers with placeholder prices, clearly marked, for the user to
   set
3. `ownerplans.ts` — limit resolution, seat counting, monthly estimate
4. Board rendering: tier, usage against limits, estimate, platform totals
5. A2 — the four health alerts

Step 1 needs applying to production by hand, as `0083` did.

## Open, needing the user

- **The actual prices** and what each tier includes. Seeded as placeholders and
  marked, so nothing invents a commercial decision.
- **Pro-rata rule** for mid-cycle seat changes — required by slice B, not by
  this one.
- **Company GSTIN and state**, for invoices in slice B.

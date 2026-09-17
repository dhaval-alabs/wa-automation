# Mindbird owner portal — the operations board

**Date:** 2026-09-17
**Repo:** wa-broadcaster (Mindbird)
**Status:** design approved, implementation pending
**Follows:** phase 0 (`0083_tenants.sql`), phase 1 (`250f1ea`)

## Why this shape

The question the first screen answers is "is anything broken right now?".

The important discovery in designing it is that the checks largely exist.
`src/lib/health.ts` already runs, per active WhatsApp number and in parallel:

- Meta token liveness and quality rating (`checkNumber`)
- webhook subscription, plus an audit of foreign apps and override callback
  URIs on the WABA (`checkSubscription` / `auditSubscribedApps`) — the hijack
  detection
- business-profile drift against a recorded baseline (`checkProfile`)
- send-count gaps against Meta's own counts (`checkSendGap`)
- template drift against a baseline (`checkTemplates`)

and fleet-wide: cron liveness, inbound freshness, LeadSquared reachability and
the CRM sync backlog. `drainHealthAlerts()` already turns state transitions into
WhatsApp alerts.

So this is not a new checking system. Building one would produce a worse copy of
a component already proven in production, and would not inherit the hijack
detection — which is the check that matters most here, because a rogue app with
an `override_callback_uri` on a WABA is how +91 95552 19007 was taken.

What is missing is not the checks. It is tenancy, ownership and memory.

## The four gaps

**1. `runHealthChecks()` is fleet-global.** It calls `listChannels()` and walks
everything, with no notion of whose numbers these are. One business's operator
must never see another's numbers, and the platform owner must see all of them
grouped.

**2. It is gated at `requireRoleAdmin()`.** That is true for any member with the
admin role — which, once Mindbird has customers, means every customer's own
admin. The owner rollup needs a distinct check.

**3. It has no memory.** Every call is a live snapshot. Nothing records that a
number was reachable an hour ago, so "broken since Tuesday" and "broken thirty
seconds ago" look identical, and a Meta outage looks the same as a revoked
token.

**4. Four failures it does not cover at all:** send failures grouped by reason,
stuck escalations, per-channel silence, and failed scheduled sends.

## Scope

**In:**

- `tenantId` on `HealthCheck`, and a tenant filter on `runHealthChecks()`
- `isPlatformOwner()` in `auth.ts`
- migration `0084`: `last_verified_at`, `last_error` on `wa_channels`
- an `owner_alerts()` SQL aggregate for the four database-only alerts
- `/admin/owner` — an owner-only board rolling up health across tenants
- `/api/owner/alerts` and `/api/owner/health`

**Out, deliberately:**

- No change to the existing Settings → System health card itself. Its route,
  `/api/admin/health`, changes in one respect: it calls
  `runHealthChecks(user.tenantId)` instead of `runHealthChecks()`. With one
  tenant that returns exactly what it returns today, so nothing an admin sees
  changes now — and once there are customers, each sees only their own numbers
  without that screen being touched again.
- No change to `drainHealthAlerts()` or the alert phone. Per-tenant alert
  routing is a later slice; until then alerts keep going where they go now.
- No revenue, plans or billing — no such table exists in this schema.
- No new checks against Meta beyond the ones health.ts already makes.

## Tenancy

`HealthCheck` gains `tenantId: string`. Every check already derives from a
channel, and phase 1 put `tenantId` on `Channel`, so this is threading a value
that is already in hand rather than a new lookup.

```ts
export interface HealthCheck {
  key: string;
  label: string;
  ok: boolean;
  warn?: boolean;
  detail: string;
  tenantId: string;      // whose number this is
}
```

`runHealthChecks(tenantId?: string)`:

- **with** a tenant — only that tenant's channels. This is what Settings calls,
  passing the caller's own tenant, so an admin sees exactly their own numbers.
- **without** — every channel, for the owner rollup. Only `isPlatformOwner()`
  callers may omit it.

The fleet-wide checks (cron, inbound, LeadSquared) are platform facts, not
tenant facts. They are returned **only** to an owner-scoped call, and carry the
company tenant so nothing has a null. A customer being shown "cron is stale" is
both meaningless to them and a leak of platform internals.

The env-primary fallback target inside `runHealthChecks` (the
`META_WA_PHONE_NUMBER_ID` number with no channel row) belongs to the company by
definition and is tagged `COMPANY_TENANT_ID`.

## Ownership

`auth.ts` has a private `isOwnerEmail()`. Export a session-level check beside it:

```ts
export async function isPlatformOwner(): Promise<boolean> {
  const u = await currentUser();
  return !!u && isOwnerEmail(u.email);
}
```

This is the security boundary of the whole portal, so it is enforced twice:

- in `src/app/admin/owner/layout.tsx`, redirecting to `/admin`, with
  `dynamic = "force-dynamic"` so it cannot be served from a stale static cache
- independently at the top of every `/api/owner/*` route

A layout check alone is one refactor from being bypassed, and the API routes are
directly addressable regardless of what the UI renders.

Note `requireRoleAdmin()` is deliberately left alone. Tightening it would change
who can reach ~30 existing admin routes, which is a separate decision from
adding an owner tier.

## Memory — migration 0084

```sql
alter table wa_channels
  add column if not exists last_verified_at timestamptz,
  add column if not exists last_error text;
```

Written by `checkNumber` on every run: `last_verified_at` set to now and
`last_error` cleared on success; `last_error` set and `last_verified_at` left
untouched on failure. So `last_verified_at` answers "when did this last
definitely work", which is the question that distinguishes a Meta blip from a
dead token.

`checkNumber(name, phoneId, token)` currently receives no channel id, so it
cannot address a row. It gains one, as `checkSendGap` already takes. The id is
empty string for the env-primary target, which has no channel row — that target
is skipped for persistence rather than being given a fabricated one.

The write is fire-and-forget. A health check that fails because it could not
record its own result would be self-defeating.

Both columns are nullable with no default: a channel that has never been checked
genuinely has no answer, and inventing `now()` would assert a verification that
never happened.

## The four database-only alerts

One SQL function, `owner_alerts()`, returning
`(kind text, tenant_id uuid, count bigint, oldest_at timestamptz, detail text)`:

| kind | source | fires when |
|---|---|---|
| `send_failed` | `wa_send_log.status='failed'` | any in the last 24h, grouped by `error_detail` |
| `escalation_stuck` | `wa_conversations.escalated_at` | open and older than 4h |
| `channel_silent` | `wa_channels` left-joined to `max(wa_conversations.last_message_at)` per `channel_id` | active channel, no traffic in 7 days |
| `scheduled_failed` | `wa_scheduled_sends.status='failed'` | any in the last 24h |

Aggregated in SQL rather than fetched and counted in JavaScript, because
PostgREST caps every response at 1000 rows and a fetch-and-count would silently
under-report on exactly the busy day when the count matters.

`send_failed` groups by `error_detail` because the reasons are not
interchangeable: a 131049 marketing cap is Meta pacing you and needs no action,
a rejected template needs a fix. A single "14 failed" number would flatten that
into noise, and a check that cries wolf gets ignored — the same reasoning
health.ts already applies to the paused CRM queue.

## The screen

`/admin/owner`, its own route tree rather than another tab on the 9,000-line
`admin/page.tsx`.

Per tenant, a card: name, status, and its failing and degraded checks with
details. Tenants with nothing wrong collapse to one green line. The platform
strip (cron, inbound, LeadSquared) sits above, since it is not any tenant's.

**Two fetches, not one.** `/api/owner/alerts` returns the SQL aggregate and
renders immediately. `/api/owner/health` makes the live Graph calls and fills in
after. Meta is the slow and rate-limited dependency, and it must never be able
to stop the rest of the board appearing — the existing route already carries
`maxDuration = 60` for this reason.

**A green card must mean "checked, and fine" — never "could not check".** Every
card carries its own state of `ok` / `failing` / `unknown`, and a Meta timeout
renders "couldn't check" in amber. Reporting an unreachable Meta as healthy is
the single worst thing an alerts board can do, and health.ts already takes this
position — `checkNumber` returns `ok: false` with "Meta unreachable" rather than
assuming the best.

## Testing

- **Gating, most attention.** A member with role `admin` but a different email is
  refused by the layout *and* by every `/api/owner/*` route. Mutation-tested: a
  fake tenant admin granted the owner role must still be refused, and removing
  either check must fail a test.
- **Tenant isolation.** `runHealthChecks(tenantA)` returns no check whose
  `tenantId` is B, with a positive control so the test cannot pass by returning
  nothing at all.
- **Platform checks.** Cron/inbound/LSQ appear in an owner-scoped call and are
  absent from a tenant-scoped one.
- **Persistence.** Success stamps `last_verified_at` and clears `last_error`;
  failure sets `last_error` and leaves `last_verified_at` alone, so the "last
  known good" time survives the failure that makes it interesting.
- **Fire-and-forget.** A database that rejects the persistence write does not
  change what the check returns.
- **Thresholds.** Each alert at and either side of its boundary — 4h escalations,
  7-day silence, the 24h windows.
- **Unknown is not healthy.** A Meta timeout renders as `unknown`, never as a
  pass. Mutation-tested, since this is the assertion that makes the board
  trustworthy.

## Order

1. `isPlatformOwner()` and the `/admin/owner` shell, gated and tested — nothing
   visible yet, but the boundary exists before anything sits behind it
2. `tenantId` on `HealthCheck`, tenant filter on `runHealthChecks()`
3. migration 0084 and the persistence write
4. `owner_alerts()` and the four database alerts
5. the board itself, two fetches

Each step leaves the portal working. Step 2 is the only one that touches an
existing screen, and it touches it by passing a value it already has.

# Team scoping — one portal, three inboxes

A lead runs through three phases on **different numbers**, and until 0073 all
three landed in one undifferentiated Live Chat.

| Phase | Team | Numbers | Channel config |
|---|---|---|---|
| Cold DM / PPC / organic — AI qualifies and collects details | `marketing` | Organic, PPC SM | `mode=full` |
| Conversion | `sales` | the coex counsellor lines | `coex=true, mode=manual` |
| Post-conversion servicing | `ops` | *(add one)* | |
| Outbound only, no human inbox | `api` | | |

## How it works

`wa_channels.team` says which phase a **number** serves.
`wa_users.team` says which phase a **person** works.
A member sees only their own team's numbers; admins and the owner see everything.

The single source of truth is [`src/lib/teams.ts`](../src/lib/teams.ts). Routes
call `visibleChannelIds(user)` and pass the answer down — they never re-derive a
scope, so there is one rule to audit rather than one per endpoint.

### null vs empty is load-bearing

`visibleChannelIds` returns:

- `null` — no restriction (owner, admins, and members with no team assigned)
- `[]` — restricted to **nothing** (a team that owns no numbers yet)
- `[ids…]` — those numbers only

Collapsing `[]` into `null` hands that member the entire inbox. There is a test
pinning this, and it fails if the two are merged.

### Where it is enforced

| Route | Guard |
|---|---|
| `GET /api/admin/conversations` | filter applied in the SQL, plus 403 on a foreign `channelId` |
| `GET/POST /api/admin/conversations/[id]` | `canSeeConversation` on the conversation's own `channel_id` |
| `GET /api/admin/contacts/profile` | conversation rows filtered — this route returns message history |
| `GET /api/admin/contacts/brief` | same |

Filtering the list is **not** enforcement on its own: without the `[id]` guard a
member could open any chat by guessing its id, and without the contacts guards
they could read the same threads via a phone lookup.

### Deliberately NOT scoped

- `/api/crm/*` authenticates with the CRM panel token (`crmAuthorized`), not a
  portal session. It is the counsellor panel embedded in LeadSquared, a
  different trust boundary. Scoping it would need a per-token team.
- **Reassigning a lead to another team's number is allowed.** That is the
  handoff the whole model exists for. The response returns `handedAway: true`
  plus a notice, because the chat then leaves the sender's own inbox and would
  otherwise read as having vanished.

## The row-cap trap

The inbox returns at most 150 conversations ordered by recency, and two WhatsApp
numbers alone hold 700+. So the number filter **must** be applied in the query.
The old client-side filter searched only the newest page and silently hid the
rest of that number's chats — the same trap that broke the analytics range
filter. A test asserts the filter reaches the query.

## Migration safety

`0073` is additive and nullable on both tables, so applying the code before the
migration cannot break anything:

- `getMemberAuthState` retries without `team` on `42703`/`PGRST204`. Without
  that retry the function returns `null`, which **logs the member out** — a
  deploy landing before the migration would sign out the whole team.
- `saveChannel` and `saveUser` drop the `team` key and retry, so numbers and
  members stay editable; the team simply isn't persisted until the column exists.

## Stage info

Live Chat also shows each lead's pipeline stage as a coloured chip, with a stage
filter. Stages come from the existing Pipeline tab (`wa_pipeline_stages`), so
there is nothing extra to configure. `stagesByPhone()` does **one** batched
query per inbox poll — the inbox refreshes every 10s, so a per-conversation
lookup would dominate the page's database traffic.

## Setup

1. Apply `supabase/migrations/0073_team_scoping.sql`.
2. Settings → WhatsApp numbers → edit each number → set **Team**.
3. Add the ops number(s) and set their team to `ops`.
4. Settings → Team → edit each member → set **Team**. Members left unassigned
   are flagged `ALL NUMBERS` in amber, because they still see everything.

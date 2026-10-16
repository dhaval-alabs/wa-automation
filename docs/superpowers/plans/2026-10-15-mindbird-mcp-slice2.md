# Mindbird MCP — Slice 2 (writes, idempotency, the proposal gate)

**Spec:** `docs/specs/2026-10-15-mindbird-mcp-design.md` (§3 tool surface, §5 audit, §6 idempotency)
**Builds on:** slice 1 (`feat/mcp-slice1`) — registry, scope filtering, route, fence.

**Goal:** an agent can change things, safely. Direct for anything reversible or
affecting one person; a human confirmation for anything that sends at scale.

## Design decisions this slice settles

**1. Reversible vs not is the line, not read vs write.** Deleting a template,
retagging a contact, pausing a sequence: all directly callable. Two tools are
not — `broadcasts_create` and `sequences_enroll_segment` — because a delivered
WhatsApp message cannot be recalled and at volume a bad one costs the WABA.

**2. Proposals are rows, not sessions.** A gated tool validates, writes a
`mcp_proposals` row, and returns a portal URL. A human opens it, sees exactly
what would happen, and dispatches. Expired proposals (24h) cannot be
dispatched: an agent's idea of "the right audience" goes stale.

**3. Idempotency is per key, not global.** `(tenant_id, key_id,
idempotency_key)` unique. A retry returns the first result; two different keys
using the same string do not collide. Required on every write tool — agents
retry, and a non-atomic claim in this codebase has already re-sent 1,739
duplicate templates.

**4. New tables take `tenant_id` NOT NULL with default `current_tenant()` and
NO company fallback.** 0093 used `coalesce(current_tenant(), COMPANY)`, and
that default is precisely what produced a cross-tenant credential when
enforcement was off (fixed in 1e92b41). A null tenant must fail the insert
loudly, not become the company silently.

## Tasks

| # | Task | Deliverable |
|---|---|---|
| 1 | Migration `0110_mcp_writes.sql` | `mcp_proposals`, `mcp_idempotency`, both RLS'd, tenant_id with no company fallback |
| 2 | `src/lib/mcp/idempotency.ts` | `withIdempotency(keyId, key, fn)` — claim, run, store, replay |
| 3 | New scopes in `apikeys.ts` | `sequences`, `templates`, `flows`, `analytics`, `settings` |
| 4 | `src/lib/mcp/tools/contactwrites.ts` | update, tag, untag, opt_out |
| 5 | `src/lib/mcp/tools/chatwrites.ts` | `chats_send` — one open conversation, Ring 2 |
| 6 | `src/lib/mcp/proposals.ts` + gated tools | validate → row → URL; never dispatches |
| 7 | `src/app/admin/proposals/[id]/page.tsx` | the human gate |
| 8 | Route: `write` dispatch + idempotency + audit outcome | ties it together |

## Review Focus

1. A retried write runs twice because the idempotency claim is not atomic.
2. A proposal is dispatched after its audience changed underneath it.
3. A gated tool actually sends because a later refactor wires it to the real sender.
4. `chats_send` sends outside the 24-hour window and fails, or worse, sends a template nobody approved.
5. A write tool is visible to a key whose scope only covers reads.

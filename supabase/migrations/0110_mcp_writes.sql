-- Storage for the MCP's write half: proposals a human must confirm, and the
-- idempotency records that stop a retrying agent acting twice.
--
-- ── Why tenant_id has no company fallback here ─────────────────────────────
--
-- 0093 gave tenant_api_keys:
--
--   alter column tenant_id set default coalesce(current_tenant(), '…0001');
--
-- current_tenant() reads a claim off the request JWT and is NULL on a
-- service-role connection, which is what db() is whenever tenant enforcement
-- is off. So that default did not protect anything — it silently stamped the
-- row as the COMPANY's, and a company-owned API key was exactly the
-- credential that skipped the MCP's isolation gate. Fixed in 1e92b41 by
-- writing tenant_id explicitly and refusing when it cannot be determined.
--
-- These tables take the lesson: the default is current_tenant() alone, so a
-- connection that cannot say who it is hits the NOT NULL and fails loudly.
-- An insert that errors is recoverable; a row filed under the wrong business
-- is not, because nothing afterwards can tell it was wrong.

-- ── Proposals ───────────────────────────────────────────────────────────────
--
-- A gated tool does not act. It validates, writes one of these, and hands
-- back a URL. The row is the whole record of what WOULD happen, so the person
-- confirming sees the agent's actual intent rather than a summary of it.
create table if not exists mcp_proposals (
  id           uuid primary key default gen_random_uuid(),
  tenant_id    uuid not null default current_tenant(),
  -- Which tool asked, and with what. Replayed verbatim on dispatch, so the
  -- thing confirmed is the thing that runs.
  tool         text not null,
  args         jsonb not null default '{}'::jsonb,
  -- What the tool worked out at proposal time: the audience size, the
  -- template, the sequence name. Shown to the human; never trusted on
  -- dispatch, because it may have gone stale.
  preview      jsonb not null default '{}'::jsonb,
  -- Who proposed it. The key PREFIX, not its id — a uuid is unmappable in
  -- the activity screen.
  proposed_by  text not null default '',
  created_at   timestamptz not null default now(),
  -- An agent's idea of "the right audience" goes stale. A proposal nobody
  -- acted on within a day is a proposal about a different list.
  expires_at   timestamptz not null default now() + interval '24 hours',
  -- null = still waiting. Set on either outcome, so a dispatched proposal
  -- cannot be dispatched again.
  decided_at   timestamptz,
  decided_by   text,
  outcome      text check (outcome in ('dispatched', 'declined'))
);

create index if not exists mcp_proposals_tenant_idx
  on mcp_proposals (tenant_id, created_at desc);

alter table mcp_proposals enable row level security;

drop policy if exists tenant_isolation on mcp_proposals;
create policy tenant_isolation on mcp_proposals for all to authenticated
  using (tenant_id = current_tenant())
  with check (tenant_id = current_tenant());

-- ── Idempotency ─────────────────────────────────────────────────────────────
--
-- Agents retry. A non-atomic claim in this codebase re-sent 1,739 duplicate
-- templates once already, so every write tool takes a key and a repeat
-- returns the first result rather than acting again.
--
-- Unique per (tenant, key, idempotency_key): two different API keys using the
-- same string are two different callers and must not collide. The INSERT is
-- the claim — whoever wins the unique index runs the work, and the loser
-- waits for the stored result. That is the atomicity; a SELECT-then-INSERT
-- is the bug this is written to avoid.
create table if not exists mcp_idempotency (
  id          uuid primary key default gen_random_uuid(),
  tenant_id   uuid not null default current_tenant(),
  key_id      uuid not null,
  idem_key    text not null,
  tool        text not null,
  -- null while the first caller is still running. A second caller seeing
  -- null knows the work is in flight rather than finished.
  result      jsonb,
  created_at  timestamptz not null default now(),
  -- Scoped by TOOL as well as by key. Agents commonly reuse one
  -- idempotency key for a whole turn, and without `tool` the second tool
  -- they call is treated as a repeat of the first: it never runs, and the
  -- first tool's result is handed back as if it had.
  unique (tenant_id, key_id, idem_key, tool)
);

create index if not exists mcp_idempotency_created_idx
  on mcp_idempotency (created_at desc);

alter table mcp_idempotency enable row level security;

drop policy if exists tenant_isolation on mcp_idempotency;
create policy tenant_isolation on mcp_idempotency for all to authenticated
  using (tenant_id = current_tenant())
  with check (tenant_id = current_tenant());

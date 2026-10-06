-- 0107_kb_concepts_rls.sql — tenant isolation for kb_concepts.
--
-- 0105 gave the table a tenant_id and indexed on it, and stopped there. The
-- column alone enforces nothing: 0085 put every other tenant-scoped table
-- behind row-level security, kb_documents and kb_chunks among them, and this
-- one was added afterwards and missed the list.
--
-- Without this, a portal request authenticated as one tenant can read and
-- write another tenant's concepts — the exact hole 0085 was written to close,
-- reopened by a new table. routescope.ts confines each handler to its tenant
-- in application code, but that is the belt; this is the braces, and the
-- braces are what hold when somebody adds a route and forgets the wrapper.
--
-- Same shape as 0085 so the two read alike and a future audit can compare
-- them: policy named tenant_isolation, current_tenant() on both sides, and the
-- insert default taken from the request's own claim, falling back to the
-- company tenant so service-role writes (cron, webhooks, the ingest pipeline)
-- keep working with no caller change.

alter table kb_concepts enable row level security;

drop policy if exists tenant_isolation on kb_concepts;
create policy tenant_isolation on kb_concepts
  for all to authenticated
  using (tenant_id = current_tenant())
  with check (tenant_id = current_tenant());

alter table kb_concepts
  alter column tenant_id
  set default coalesce(current_tenant(), '00000000-0000-0000-0000-000000000001'::uuid);

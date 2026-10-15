-- Scope the idempotency claim by TOOL as well as by key.
--
-- 0110 shipped `unique (tenant_id, key_id, idem_key)` and was applied before
-- the QA pass found what that leaves open: agents commonly reuse one
-- idempotency key for a whole turn, so the SECOND tool they call looks like
-- a repeat of the first. It never runs, and the first tool's result is
-- handed back as if it had — an agent calls contacts_tag and then
-- chats_send, no message is sent, and it is told {"tagged":true}.
--
-- 0110 in the repository now carries the corrected index, which is what a
-- fresh environment gets. This is the same change for an environment where
-- 0110 is already applied, so the two end in the same place.
--
-- Safe to run twice, and safe on a populated table: the new constraint is
-- strictly weaker than the old one, so no existing row can violate it.

alter table mcp_idempotency
  drop constraint if exists mcp_idempotency_tenant_id_key_id_idem_key_key;

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conrelid = 'mcp_idempotency'::regclass
      and conname = 'mcp_idempotency_tenant_key_idem_tool_key'
  ) then
    alter table mcp_idempotency
      add constraint mcp_idempotency_tenant_key_idem_tool_key
      unique (tenant_id, key_id, idem_key, tool);
  end if;
end $$;

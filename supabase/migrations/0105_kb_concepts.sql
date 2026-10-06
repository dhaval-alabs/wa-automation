-- 0105_kb_concepts.sql — the OKF library: one row per concept, with a status
-- that decides whether the assistant may use it.
--
-- ── Why this exists next to kb_documents/kb_chunks ──────────────────────────
--
-- Ten documents were uploaded by different people over several months and nine
-- of them restate the same knowledge: fees appear in 9 of 10, eligibility in 9,
-- the centres in 8. Exact-text duplication is 0%, so none of it is visible to a
-- hash or to anyone reading the document list.
--
-- A chunk cannot fix that, because a chunk has no identity — it is the 412th
-- 1,000-character window of a file, and there is no way to say "this is the
-- fee, and that other passage is the same fact stated again". A concept has a
-- PATH, so the second statement of the fee is recognisably the same subject as
-- the first, and the two can be merged or held apart deliberately.
--
-- kb_documents stays as the record of what was uploaded (provenance, re-sync,
-- the audit trail). kb_chunks stays as the vector index. This table sits
-- between them: the thing people edit and the thing embeddings are built FROM.
--
-- ── status is the safety property ───────────────────────────────────────────
--
--   active      the assistant may answer from it. At most one per path.
--   pending     awaiting review. NEVER embedded, never retrievable.
--   superseded  replaced; kept for provenance and audit. Never embedded.
--
-- Today a file dropped into the portal is retrievable minutes later with no
-- review, so a careless upload silently changes what the bot tells a lead.
-- With this, a contradicting upload lands `pending` while the live answer stays
-- `active`, and only `active` rows are ever embedded — so retrieval is never
-- choosing between two versions of the truth.

create table if not exists kb_concepts (
  id           uuid primary key default gen_random_uuid(),

  -- OKF identity. The path IS the concept, so it is unique among live rows —
  -- enforced by the partial index below rather than a plain unique constraint,
  -- because a superseded row keeps its path for the audit trail and several
  -- pending candidates may legitimately be queued against one live concept.
  path         text not null,
  area         text not null,
  type         text not null,

  -- OKF front matter.
  title        text,
  description  text,
  resource     text,
  tags         text[] not null default '{}',
  body         text not null default '',
  -- Fields the spec does not reserve. "The producer decides what other fields
  -- each document carries", so these are kept rather than dropped.
  extra        jsonb not null default '{}'::jsonb,

  status       text not null default 'pending'
                 check (status in ('active', 'pending', 'superseded')),
  -- Why a row is pending, in words a reviewer can act on.
  review_note  text,

  -- Every upload that has contributed to this concept. An array, not a single
  -- column, because a merged concept genuinely comes from several and losing
  -- that makes a disputed fact untraceable.
  sources      text[] not null default '{}',
  document_id  uuid references kb_documents(id) on delete set null,

  -- How confidently the classifier placed it. Low values are review fodder.
  confidence   real,

  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now(),
  tenant_id    uuid not null default '00000000-0000-0000-0000-000000000001'
);

-- One live concept per path per tenant. Partial, so superseded history and
-- queued pending candidates do not collide with it.
create unique index if not exists kb_concepts_active_path_idx
  on kb_concepts (tenant_id, path)
  where status = 'active';

-- The publish path reads active rows by area; the review queue reads pending
-- oldest-first. Both are hot enough to deserve their own index.
create index if not exists kb_concepts_area_status_idx on kb_concepts (tenant_id, area, status);
create index if not exists kb_concepts_pending_idx on kb_concepts (tenant_id, created_at)
  where status = 'pending';

-- Channel scoping (wa_channels.kb_tag) filters on tags.
create index if not exists kb_concepts_tags_idx on kb_concepts using gin (tags);

-- Which document a concept came from, for re-ingest and for deletion cascade.
create index if not exists kb_concepts_document_idx on kb_concepts (document_id);

-- Link a chunk back to the concept it was built from, so a re-embed can
-- replace exactly one concept's vectors instead of a whole document's. Today
-- editing one line re-chunks and re-embeds all 1,171 chunks of its file.
alter table kb_chunks add column if not exists concept_id uuid
  references kb_concepts(id) on delete cascade;
create index if not exists kb_chunks_concept_idx on kb_chunks (concept_id);

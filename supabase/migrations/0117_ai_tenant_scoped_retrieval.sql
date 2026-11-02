-- 0117: tenant-explicit retrieval for the AI answer path.
--
-- The existing match functions (0003, 0005, 0034, 0047, 0106) take no tenant.
-- They are SECURITY INVOKER, so a confined tenant client is protected by RLS —
-- but the company runs on the service client, which bypasses RLS, so the
-- company bot searched EVERY business's knowledge base and answer cache. They
-- also returned chunks of documents still 'processing' or 'failed'.
--
-- These replacements take the tenant as a required argument and filter by it
-- inside the query. A NULL tenant matches nothing (fail closed). Document
-- chunks are only returned for documents whose status is 'ready'; concept
-- chunks only for 'active' concepts.
--
-- New names rather than changed signatures, so the application can detect a
-- database where this has not been applied yet (PostgREST "function not
-- found") and fall back to the old functions plus an ownership post-filter in
-- application code (src/lib/store.ts). The old functions are left in place
-- until every deploy reads the new ones; drop them in a later migration.
--
-- The document functions also exclude concept chunks (c.concept_id is not
-- null). Those carry their source document's id, so the old functions served
-- them from the DOCUMENT index too — including vectors of concepts since
-- superseded — although 0106 documents the two indexes as separate.
--
-- Additive and idempotent. Rollback: drop the five functions below.

create or replace function kb_match_chunks(
  p_tenant uuid,
  query_embedding vector(768),
  match_count int,
  doc_tag text default null
)
returns table (content text, document_id uuid, similarity float)
language sql stable as $$
  select c.content, c.document_id, 1 - (c.embedding <=> query_embedding) as similarity
  from kb_chunks c
  join kb_documents d on d.id = c.document_id
  where p_tenant is not null
    and c.tenant_id = p_tenant
    and d.tenant_id = p_tenant
    and d.status = 'ready'
    and c.concept_id is null
    and (doc_tag is null or d.tag = doc_tag)
  order by c.embedding <=> query_embedding
  limit match_count;
$$;

create or replace function kb_match_chunks_text(
  p_tenant uuid,
  query_text text,
  match_count int,
  doc_tag text default null
)
returns table (content text, document_id uuid, rank float)
language sql stable as $$
  select c.content, c.document_id,
         ts_rank(c.content_tsv, websearch_to_tsquery('english', query_text)) as rank
  from kb_chunks c
  join kb_documents d on d.id = c.document_id
  where p_tenant is not null
    and c.tenant_id = p_tenant
    and d.tenant_id = p_tenant
    and d.status = 'ready'
    and c.concept_id is null
    and (doc_tag is null or d.tag = doc_tag)
    and c.content_tsv @@ websearch_to_tsquery('english', query_text)
  order by rank desc
  limit match_count;
$$;

create or replace function kb_match_concept_chunks(
  p_tenant uuid,
  query_embedding vector(768),
  match_count int,
  concept_tag text default null
)
returns table (content text, document_id uuid, concept_id uuid, similarity float)
language sql stable as $$
  select c.content, c.document_id, c.concept_id,
         1 - (c.embedding <=> query_embedding) as similarity
  from kb_chunks c
  join kb_concepts k on k.id = c.concept_id
  where p_tenant is not null
    and c.tenant_id = p_tenant
    and k.tenant_id = p_tenant
    and k.status = 'active'
    and (concept_tag is null or k.tags @> array[concept_tag])
  order by c.embedding <=> query_embedding
  limit match_count;
$$;

create or replace function kb_match_concept_chunks_text(
  p_tenant uuid,
  query_text text,
  match_count int,
  concept_tag text default null
)
returns table (content text, document_id uuid, concept_id uuid, rank float)
language sql stable as $$
  select c.content, c.document_id, c.concept_id,
         ts_rank(c.content_tsv, websearch_to_tsquery('english', query_text)) as rank
  from kb_chunks c
  join kb_concepts k on k.id = c.concept_id
  where p_tenant is not null
    and c.tenant_id = p_tenant
    and k.tenant_id = p_tenant
    and k.status = 'active'
    and (concept_tag is null or k.tags @> array[concept_tag])
    and c.content_tsv @@ websearch_to_tsquery('english', query_text)
  order by rank desc
  limit match_count;
$$;

create or replace function semantic_cache_match(
  p_tenant uuid,
  query_embedding vector(768),
  match_count int default 1
)
returns table (id uuid, question text, answer text, source text, similarity float)
language sql stable as $$
  select c.id, c.question, c.answer, c.source,
         1 - (c.embedding <=> query_embedding) as similarity
  from wa_semantic_cache c
  where p_tenant is not null
    and c.tenant_id = p_tenant
  order by c.embedding <=> query_embedding
  limit match_count;
$$;

-- Chunks written before this change relied on the column default for their
-- tenant. Make each chunk's tenant agree with its document's, so the
-- c.tenant_id = d.tenant_id = p_tenant filter above cannot hide a document's
-- own chunks from it.
update kb_chunks c
   set tenant_id = d.tenant_id
  from kb_documents d
 where d.id = c.document_id
   and c.tenant_id is distinct from d.tenant_id;

-- Hybrid retrieval: add Postgres full-text search over chunks so exact terms
-- (course names, acronyms like "PGP", numbers, dates) that pure vector search
-- misses are still recovered. The app fuses these keyword hits with the vector
-- hits via Reciprocal Rank Fusion (lib/kb.ts). Until this migration is applied
-- the keyword RPCs simply error and the app degrades to vector-only retrieval.

-- A maintained tsvector of each chunk's text + a GIN index for fast @@ matching.
alter table kb_chunks add column if not exists content_tsv tsvector
  generated always as (to_tsvector('english', content)) stored;
create index if not exists kb_chunks_tsv_idx on kb_chunks using gin (content_tsv);

-- Keyword search: top-k chunks by text rank. Mirrors match_kb_chunks' return
-- shape (content, document_id) but ranks by ts_rank instead of cosine. An empty
-- or lexeme-free query yields an empty tsquery → no rows (safe).
create or replace function match_kb_chunks_text(query_text text, match_count int)
returns table (content text, document_id uuid, rank float)
language sql stable as $$
  select c.content, c.document_id,
         ts_rank(c.content_tsv, websearch_to_tsquery('english', query_text)) as rank
  from kb_chunks c
  where c.content_tsv @@ websearch_to_tsquery('english', query_text)
  order by rank desc
  limit match_count;
$$;

-- Tag-scoped keyword search (mirror of match_kb_chunks_by_tag) — keeps course
-- isolation for flow-scoped chats while still recovering exact-term matches.
create or replace function match_kb_chunks_text_by_tag(query_text text, match_count int, doc_tag text)
returns table (content text, document_id uuid, rank float)
language sql stable as $$
  select c.content, c.document_id,
         ts_rank(c.content_tsv, websearch_to_tsquery('english', query_text)) as rank
  from kb_chunks c
  join kb_documents d on d.id = c.document_id
  where d.tag = doc_tag and c.content_tsv @@ websearch_to_tsquery('english', query_text)
  order by rank desc
  limit match_count;
$$;

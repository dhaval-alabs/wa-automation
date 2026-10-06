-- 0106_kb_concept_search.sql — retrieval over the OKF library.
--
-- Concept vectors and document vectors share kb_chunks, told apart by
-- concept_id (0105). They have to be searched separately: with both visible at
-- once the assistant would see the old passage AND the concept built from it,
-- which is the duplicate-answer problem this whole exercise exists to remove,
-- reintroduced one layer down.
--
-- These are NEW functions rather than changes to match_kb_chunks and friends.
-- The old ones keep working untouched, so switching the library on is an env
-- flag and switching it back is the same flag — no migration, no re-embed, no
-- window where retrieval is broken either way.
--
-- ── Only active concepts are answerable ─────────────────────────────────────
--
-- The join to kb_concepts is filtered on status = 'active', so a pending or
-- superseded concept cannot be retrieved even if its vectors are still in the
-- table. The publish step already avoids embedding them; this makes it
-- structural rather than a promise the application has to keep. A quarantined
-- upload must never reach a lead, and that guarantee should not depend on
-- every future caller remembering it.
--
-- ── Tags, not document tags ─────────────────────────────────────────────────
--
-- Channel scoping (wa_channels.kb_tag) used to filter kb_documents.tag, one
-- value per upload. A concept carries an ARRAY, because a merged concept
-- genuinely belongs to every source that contributed — the brochure's fee and
-- the website's fee become one concept tagged with both, and a number scoped
-- to either must still reach it. A null tag means "no scope", not "no match".

create or replace function match_kb_concept_chunks(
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
  where k.status = 'active'
    and (concept_tag is null or k.tags @> array[concept_tag])
  order by c.embedding <=> query_embedding
  limit match_count;
$$;

create or replace function match_kb_concept_chunks_text(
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
  where k.status = 'active'
    and (concept_tag is null or k.tags @> array[concept_tag])
    and c.content_tsv @@ websearch_to_tsquery('english', query_text)
  order by rank desc
  limit match_count;
$$;

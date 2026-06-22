# AI Knowledge Base — RAG Workflow

How the Alabs Connect knowledge base and AI auto-reply actually work, as
implemented in the codebase. There are **two pipelines**: a **write path**
(knowledge → vectors) and a **read path** (question → reply). The read path is
deliberately built as a *cheap-first cascade* so most messages never reach the
LLM.

> Stack: Google Gemini (embeddings + chat) + Postgres `pgvector`, fronted by a
> memory → FAQ → semantic-cache router. The SaaS build mirrors this but is
> per-tenant and per-provider (Gemini / OpenAI / Anthropic).

---

## Part 1 — Ingestion (how knowledge becomes searchable)

Runs when a document is added in **AI Knowledge Base**.
Entry point: `src/app/api/admin/kb/route.ts` · pipeline: `src/lib/kb.ts`.

```
Upload (PDF / DOCX / TXT / MD / JSON / URL / pasted text)
   │   status = "processing", HTTP returns immediately
   ▼
EXTRACT  → pdf-parse · mammoth · cheerio (URL scrape, SSRF-guarded)
   ▼
CHUNK    → split on paragraphs; TARGET 1000 chars, OVERLAP 150 chars
   ▼
EMBED    → Gemini  gemini-embedding-001,  768 dimensions, batches of 100
   ▼
STORE    → Postgres pgvector: kb_documents + kb_chunks(embedding vector(768))
           HNSW index, cosine ops
   ▼
status = "ready" (or "failed" + error)  ·  SHA-256 of text saved for change detection
```

- Ingestion is **fire-and-forget** via Next.js `after()` — the upload returns
  instantly; embedding happens after the response.
- **URL docs auto-refresh**: a cron (`src/app/api/cron/process-queue/route.ts`)
  re-crawls URL sources older than 6h (max 3 per run). If the SHA-256 hash is
  unchanged, it skips re-embedding.
- Docs can carry a **tag** (a flow's "primary knowledge") for scoped retrieval.

### Storage schema (`supabase/migrations/0003_kb.sql`)

| Table | Key columns |
|---|---|
| `kb_documents` | `id, title, source_type, source_ref, status, error, chunk_count, created_at` (+ `content_hash`, `last_synced_at`, `tag`) |
| `kb_chunks` | `id, document_id, chunk_index, content, embedding vector(768)` — HNSW index `vector_cosine_ops` |

Retrieval RPCs: `match_kb_chunks(query_embedding, match_count)` and the
tag-scoped `match_kb_chunks_by_tag(...)`, both returning
`1 - (embedding <=> query_embedding)` as cosine similarity.

---

## Part 2 — Answering (how a reply is produced)

Orchestrator: `src/lib/assistant.ts` → `respondToConversation()`, called from
the channel webhooks.

### Stage 0 — Pre-flight gates (cheapest, no AI)

In order; any of these short-circuits the whole thing:

- Global kill switch `LLM_BOT_ENABLED`, per-chat `botEnabled` / `paused`
- **24-hour window** — won't reply to messages older than 24h (Meta rule)
- Opt-out list, **daily send cap** (derived from your Meta tier × safety %),
  active drip enrollment
- `claimReply()` — atomic lock so exactly one runner answers
- **Explicit human request** regex ("talk to an agent", "customer care") →
  escalate immediately, no AI

### Stage 1 — Agent auto-routing (which persona answers)

`src/lib/aihub.ts` → `pickAgentForQuery()`. Embeds the question once and
cosine-matches it against each agent's routing vector (built from name +
description + routing keywords).

- Floor `ROUTE_MIN_SIMILARITY = 0.35` (below = off-topic, keep current)
- Hysteresis `ROUTE_SWITCH_MARGIN = 0.04` (only switch personas if the new one
  is *clearly* better — avoids flip-flopping mid-chat)

### Stage 2 — Knowledge Router: 3 cheap layers tried BEFORE RAG

`src/lib/router/index.ts`. This is the cost-saver — a hit here means **no LLM
call at all**.

| Order | Layer | Matches on | Threshold |
|---|---|---|---|
| 1 | **Memory** (`router/memory.ts`) | follow-up phrases ("tell me more", "aur batao") → re-serves last FAQ's detailed answer | regex, conf 1.0 |
| 2 | **FAQ index** (`router/faq.ts`) | curated `faq.json`, 3 tiers: exact → phrasing → keyword | exact = 1.0 · phrasing **0.85** · keyword **0.55** (0.41 with category boost) |
| 3 | **Semantic cache** (`router/cache.ts`) | past RAG answers in `wa_semantic_cache` (pgvector); exact-text then vector | vector **0.92** |

Two safety mechanisms here:

- **Deflection guard** — if a FAQ/cache answer looks like a brush-off
  ("contact our counselor"), it first runs `kbCoverage()` (≥ **0.45**); if the
  KB actually has the answer, it *overrides* the canned reply and falls through
  to RAG.
- **Cache-poisoning guard** — a cached answer that opens with a personalized
  greeting ("Hi Rahul,…") is detected, **purged**, and bypassed, so one
  customer's personalized reply is never served to another.

### Stage 3 — RAG fallback (only on a full router miss)

`src/lib/llm.ts` → `generateReply()`:

```
embed query (reuses the embedding already computed upstream)
   ▼
retrieve(query, k=8, primaryTag)   →  match_kb_chunks RPC (cosine via <=>)
   │   tagged docs filtered at PRIMARY_FLOOR 0.5, merged with general KB, deduped
   ▼
filter chunks: similarity ≥ MIN_SIMILARITY 0.45
   ▼
relevant.length === 0  AND no agent AND no tools AND no media?
   └─ YES → SOFT_FALLBACK ("tell me a little more…") — keep chat open, don't escalate
   └─ NO  → assemble prompt and call the model
```

### Stage 4 — Prompt assembly & generation

Model: **`gemini-2.5-flash`** (per-agent override allowed),
`maxOutputTokens: 1024`, `thinkingBudget: 0` (speed), 24s timeout (60s with
media), 2 tries with backoff on transient errors.

System instruction is built from: **persona** → constraints → product info →
**known customer profile** (so it never re-asks the name) → **grounding rules**
→ function rules → WhatsApp formatting rules → **business context** (the
numbered `[1]…[8]` retrieved chunks).

The single most important rule is **context-conditional grounding**:

- **KB has context** → "share the specifics confidently, quote the actual
  numbers, do NOT deflect."
- **KB empty** → "Do NOT state, guess, or imply ANY facts/prices/dates — you
  have no verified source. Ask one clarifying question or offer the team."
  *(This is the anti-hallucination clamp.)*

**Function calling / tools** (up to 3 rounds): a built-in `remember_customer`
(saves name / email / city / interest, with guards so it won't save the agent's
own name or a name the user was addressing) plus any custom lead-capture
functions (save-to-attribute + optional SSRF-guarded webhook, can flag
`escalate`).

**Multimodal**: up to 4 recent media files, ≤16 MB total, inlined as base64 —
images (all), PDF, short video.

### Stage 5 — Post-process, send, learn

- Strip any `"Maya:"` name prefix; if the reply contains a URL, send it as a
  **WhatsApp CTA button** (`sendSmart`).
- **Escalation** if: explicit human request · model emits `[[ESCALATE]]`
  (guarded against false positives on benign short messages) · a function
  flagged it. Escalation only *flags* the chat for a human — it doesn't silence
  the bot until a human actually replies.
- On a successful RAG answer, `recordRagAnswer()` **writes it into the semantic
  cache** (reusing the embedding) — so the next similar question is answered by
  Stage 2 for free. Guards: never caches the generic fallback; never caches a
  personalized answer.

---

## The numbers that matter

| Constant | Value | Role |
|---|---|---|
| Embedding model / dim | `gemini-embedding-001` / **768** | doc + query vectors |
| Chunk size / overlap | **1000 / 150** chars | ingestion |
| Chat model | `gemini-2.5-flash` | generation |
| `MIN_SIMILARITY` | **0.45** | RAG chunk relevance floor |
| `kbCoverage` floor | **0.45** | deflection-override probe |
| `PRIMARY_FLOOR` | **0.5** | tagged-doc cutoff |
| Cache hit | **0.92** | semantic cache reuse |
| FAQ tiers | 0.85 / 0.55 | phrasing / keyword |
| Agent routing | 0.35 + 0.04 margin | persona switch |
| top-k | **8** retrieved, all ≥ 0.45 used | context size |

---

## File map

| Concern | File |
|---|---|
| KB upload API | `src/app/api/admin/kb/route.ts` |
| Extract / chunk / embed / retrieve | `src/lib/kb.ts` |
| Vector storage + RPCs | `supabase/migrations/0003_kb.sql` (+ `0032`, `0034`) |
| URL auto-sync cron | `src/app/api/cron/process-queue/route.ts` |
| Orchestration / gating / escalation | `src/lib/assistant.ts` |
| Prompt assembly, generation, tools | `src/lib/llm.ts` |
| Agent personas + auto-routing | `src/lib/aihub.ts` |
| Knowledge Router (entry) | `src/lib/router/index.ts` |
| Router layers | `src/lib/router/memory.ts`, `faq.ts`, `cache.ts` |
| Semantic cache schema | `supabase/migrations/0005_router.sql` |

---

## The big picture

It's a **layered** retrieval system, not plain RAG — Gemini embeddings +
pgvector (cosine / HNSW), fronted by memory → FAQ → semantic-cache layers that
deflect most traffic before any LLM call, with coverage-override and
cache-poisoning guards keeping answers fresh and grounded.

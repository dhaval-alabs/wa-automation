# Organising the knowledge base as an OKF library

**Status:** proposal · 6 Oct 2026
**Problem:** anyone can upload any knowledge base, and the result is ten
overlapping documents with no way to tell which one the bot should believe.

---

## What is actually wrong

Measured against the live corpus (10 documents, 1,819 chunks, ~367k tokens):

| Subject | Documents stating it |
|---|---|
| Data Analytics course | 9 / 10 |
| fees / pricing | 9 / 10 |
| placement % | 9 / 10 |
| eligibility | 9 / 10 |
| batch dates | 9 / 10 |
| refund policy | 8 / 10 |
| centres (Noida/Gurgaon/Bangalore) | 8 / 10 |

Exact-text duplication is 0%. Subject duplication is near total. The ten
uploads are nine restatements of one body of knowledge, worded differently.

When a lead asks "what is the fee", retrieval ranks nine competing passages by
cosine similarity and returns whichever embeds closest. Similarity is not
recency and not correctness, so **the bot's answer depends on phrasing rather
than on which statement is true.** No score reflects this: the router's
retrieval scores sit at a median of 0.885 with nothing below the 0.45 floor,
because a confident match on a stale passage scores exactly like a confident
match on a current one.

A second, smaller fault: the single `tag` field does two incompatible jobs —
provenance (`brochure`, `mail`, `website`) and scope (which channel may use the
document, via `wa_channels.kb_tag`). Hence `Website` and `website` as separate
values, two untagged documents, and one document tagged
`gmail+brochure+website` because three scopes would not fit in one field.

### What this design does NOT claim

It is not established that the documents contradict each other. Regex probes
over the corpus could not separate "different courses have different fees"
from "two documents disagree about one course". That question cannot be
answered until concepts are bound to subjects — which is the first thing this
design does, and the conflict report is how the question gets answered.

---

## The shape of the fix

OKF gives four slots where there is currently one.

| Slot | Carries | Example |
|---|---|---|
| `path` | **subject** — what it is about | `fees/tuition-and-emi.md` |
| `type` | what kind of thing it is | `policy`, `course`, `faq` |
| `tags` | **scope / audience**, many per concept | `[website, brochure, mail]` |
| `extra.source` | **provenance** | `Brochure` |

The library is therefore organised **by subject, not by upload**. An upload
stops being a place and becomes a label. Nine "fees" passages collapse into one
`fees/tuition-and-emi.md` carrying every source's tag, so every channel that
could reach the content before still can.

```
knowledge/
  index.md
  courses/      data-analytics · data-science-and-ai · full-stack-ai · genai …
  fees/         tuition-and-emi · refund-policy · scholarships
  centres/      noida · gurgaon · bangalore · online
  admissions/   eligibility · batch-dates · application-process
  placements/   outcomes · support · partner-companies
  company/      about · accreditation · faculty
  masterclass/  schedule · registration
  faq/          one concept per question leads actually ask
```

The taxonomy is a **fixed spine**, defined once and editable in the portal.
Uploads may not create areas. That single rule is what stops the library's
shape depending on who uploaded what, and it is the direct fix for the dry
run's nine areas named after their source files.

---

## The ingest pipeline

Every upload, whatever its format and whoever sent it, takes the same path.

```
1  EXTRACT    file / url / text  ->  text                     exists
2  DECOMPOSE  text  ->  concepts (headings, size-capped)      exists (90b6f06)
3  CLASSIFY   concept  ->  area + type                        new
4  MATCH      find existing concepts on the same subject      new
5  RECONCILE  agree -> merge   ·   disagree -> quarantine     new
6  PUBLISH    active concepts  ->  embeddings  ->  retrieval  rewire
```

### 3 · Classify

Each area carries a centroid embedding. A concept is filed under the nearest
centroid, and the margin between the best and second-best area is its
confidence. Below a margin threshold it goes to review rather than being
guessed into a bucket.

This reuses the embedding the ingest path already computes — no extra model
call, no new dependency, and it is deterministic for a given set of centroids.

Note what has happened: embeddings move from the **query path**, where every
answer is a fresh gamble, to the **build path**, where the result is a fixed
library a human reviews once. The same tool, used where its failure mode is
cheap.

### 4 · Match

Within the assigned area, compare against existing concepts by cosine
similarity at a high threshold (~0.85 — far above the 0.45 retrieval floor;
this is "the same subject", not "possibly relevant").

### 5 · Reconcile — the safety property

| Case | Outcome |
|---|---|
| No match | publish as `active` |
| Match, facts agree | merge: union `tags`, append source, keep one canonical concept |
| Match, facts differ | **existing stays `active`; the new one lands `pending`** with a side-by-side diff |

The third row is the answer to "anyone can upload any KB".

> **An upload can never silently change what the bot tells a lead.**

Today it can: a file dropped into the portal is retrievable minutes later with
no review. Under this design a conflicting upload is quarantined and the
current answer stays live until a person chooses. That is the single most
valuable guarantee here, and it is worth more than the tidier directory tree.

Fact comparison is scoped to the matched subject, because the blunt global
version produces mostly false positives: sixteen different "min CTC" values
across the corpus are overwhelmingly different courses, not disagreements.

### 6 · Publish

`kb_concepts.status` is one of:

- **`active`** — embedded, retrievable. Exactly one per subject.
- **`pending`** — awaiting review. **Not embedded.**
- **`superseded`** — replaced, retained for provenance and audit. **Not embedded.**

Only `active` reaches the vector index, so retrieval can no longer choose
between nine versions of an answer — there is one.

---

## What reaches a human

Two things, and nothing else:

1. a concept filed with low confidence
2. a factual conflict with an existing concept

Everything else is automatic. The review queue is the portal's only new
obligation, and it shrinks as the taxonomy settles.

---

## Scope and channels

`tags` unions across merged sources. `wa_channels.kb_tag` filters on `tags`
rather than on the old per-document field. A channel scoped to `brochure`
still sees a merged concept that came partly from the brochure, so no channel
loses access to anything it has today. The `Website`/`website` case split
disappears because tags are normalised on write.

---

## Migration

1. **Define the taxonomy** — derived from the 104 real `RAG_USED` questions and
   live conversations, not from reading the brochure. What leads ask is the
   only evidence of what the library is for.
2. **Bulk-classify** the 1,515 decomposed concepts into it.
3. **Work the conflict queue once.** This is content work, not engineering:
   when the brochure says one fee and the website another, someone who knows
   the current fee decides. The tool's job is to show the disagreement
   clearly, never to pick.
4. **Rebuild the index from `active` only.**
5. **Evaluate before cutover.** Golden question set, old retrieval vs new, side
   by side. Switch only when new ≥ old.

Step 3 is the honest cost and the one that cannot be automated away. Its size
is unknown until step 2 runs — which is why the conflict report should be
built and run before anyone commits to a timeline.

---

## Why this is worth doing

Not because the directory tree is tidier. Because afterwards:

- there is exactly **one place** the bot can learn what the fee is
- a careless upload **cannot** change a live answer
- every fact carries **where it came from**
- the knowledge is **plain Markdown** and leaves whenever you want it to

The retrieval scores will probably not move. The failure this fixes does not
show up in them.

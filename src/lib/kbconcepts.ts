// The OKF library's store and ingest pipeline.
//
// An upload arrives, is broken into concepts, each concept is filed into the
// fixed subject spine, and only then is it allowed — or not allowed — to
// become something the assistant answers from.
//
//     EXTRACT -> DECOMPOSE -> CLASSIFY -> MATCH -> RECONCILE -> PUBLISH
//      exists      okf.ts    kblibrary  this file  kblibrary    status
//
// The rule the whole thing exists to enforce:
//
//     an upload can never silently change what the assistant tells a lead
//
// Today a file dropped into the portal is retrievable minutes later with no
// review. Here, an upload that contradicts a published concept lands `pending`
// and the live answer keeps being used until a person chooses between them.
// Only `active` rows are ever embedded, so retrieval is never picking between
// two versions of the truth.
import { db } from "./supabase";
import { errorMessage } from "./errors";
import { decompose, conceptToText, conceptSlug, type OkfConcept } from "./okf";
import { classifyByKeywords, reconcile, areaBySlug, type LibraryConcept } from "./kblibrary";

/**
 * Below this there is no answer under the heading, only the heading.
 *
 * Measured on the BODY, deliberately. An earlier version tested the rendered
 * text (title + description + body) against 120 characters and dropped "The
 * fee is Rs 85,000 and EMI is available over 6 months" — a complete, useful
 * answer — because the whole thing came to ninety. The fragments actually
 * worth dropping are headings with nothing beneath them: "Offers",
 * "Policies", "Important Dates", 116 of them in the real corpus. Those have
 * an empty body whatever their title says.
 */
const SUBSTANTIVE_BODY_CHARS = 40;

/**
 * How sure the classifier must be before a concept is filed without review.
 *
 * Measured over the real corpus: p50 confidence is 0.71 and only 2% of placed
 * concepts fall under 0.15, so this holds back the genuinely marginal ones
 * without flooding the queue.
 */
const MIN_CONFIDENCE = 0.15;

export interface StoredConcept {
  id: string;
  path: string;
  area: string;
  type: string;
  title: string | null;
  description: string | null;
  body: string;
  tags: string[];
  status: "active" | "pending" | "superseded";
  reviewNote: string | null;
  sources: string[];
  confidence: number | null;
  documentId: string | null;
}

const map = (r: Record<string, unknown>): StoredConcept => ({
  id: String(r.id),
  path: String(r.path ?? ""),
  area: String(r.area ?? ""),
  type: String(r.type ?? ""),
  title: (r.title as string | null) ?? null,
  description: (r.description as string | null) ?? null,
  body: String(r.body ?? ""),
  tags: (r.tags as string[] | null) ?? [],
  status: (r.status as StoredConcept["status"]) ?? "pending",
  reviewNote: (r.review_note as string | null) ?? null,
  sources: (r.sources as string[] | null) ?? [],
  confidence: (r.confidence as number | null) ?? null,
  documentId: (r.document_id as string | null) ?? null,
});

// ── Reads ────────────────────────────────────────────────────────────────────

/**
 * The concepts the assistant may answer from.
 *
 * This is the ONLY list the embedding build should ever read. A pending or
 * superseded concept reaching the vector index would reintroduce exactly the
 * problem the status column exists to remove.
 */
export async function listActiveConcepts(area?: string): Promise<StoredConcept[]> {
  let q = db().from("kb_concepts").select("*").eq("status", "active");
  if (area) q = q.eq("area", area);
  const { data } = await q.order("path").limit(5000);
  return (data ?? []).map(r => map(r as Record<string, unknown>));
}

/** The review queue: what a person has to decide, oldest first. */
export async function listPendingConcepts(limit = 200): Promise<StoredConcept[]> {
  const { data } = await db().from("kb_concepts").select("*")
    .eq("status", "pending").order("created_at").limit(limit);
  return (data ?? []).map(r => map(r as Record<string, unknown>));
}

async function conceptById(id: string): Promise<StoredConcept | null> {
  const { data } = await db().from("kb_concepts").select("*").eq("id", id).maybeSingle();
  return data ? map(data as Record<string, unknown>) : null;
}

// ── Review decisions ─────────────────────────────────────────────────────────

/**
 * Publish a pending concept, retiring whatever it replaces.
 *
 * The retire happens FIRST. The live row and the newcomer share a path, and a
 * partial unique index allows only one active row per path — so promoting
 * before retiring would be rejected by the database and leave the queue stuck
 * with no explanation.
 */
export async function approveConcept(id: string): Promise<boolean> {
  try {
    const c = await conceptById(id);
    if (!c) return false;
    await db().from("kb_concepts")
      .update({ status: "superseded", updated_at: new Date().toISOString() })
      .eq("path", c.path).eq("status", "active");
    await db().from("kb_concepts")
      .update({ status: "active", review_note: null, updated_at: new Date().toISOString() })
      .eq("id", id);
    return true;
  } catch (err) {
    console.error("[kb] approve failed:", errorMessage(err));
    return false;
  }
}

/**
 * Discard a pending concept. The live answer is untouched.
 *
 * Superseded rather than deleted: a rejected upload is evidence of what
 * somebody believed, and the next person to query the same fact should be able
 * to see that it was considered and turned down.
 */
export async function rejectConcept(id: string, note?: string): Promise<boolean> {
  try {
    await db().from("kb_concepts").update({
      status: "superseded",
      review_note: note ?? "rejected in review",
      updated_at: new Date().toISOString(),
    }).eq("id", id);
    return true;
  } catch (err) {
    console.error("[kb] reject failed:", errorMessage(err));
    return false;
  }
}

// ── Ingest ───────────────────────────────────────────────────────────────────

export interface IngestResult {
  /** New subjects, now answerable. */
  published: number;
  /** Restatements folded into an existing concept. */
  merged: number;
  /** Conflicting or unplaceable — waiting for a person. */
  quarantined: number;
  /** Fragments too thin to be a concept at all. */
  skipped: number;
  notes: string[];
}

/**
 * Turn one uploaded document into library concepts.
 *
 * Runs after the upload has been extracted to text, alongside the existing
 * chunk-and-embed path rather than instead of it — so nothing about how the
 * assistant answers changes until the library is deliberately switched on.
 */
export async function ingestToLibrary(
  doc: { id: string; title: string; tag?: string | null },
  text: string,
): Promise<IngestResult> {
  const out: IngestResult = { published: 0, merged: 0, quarantined: 0, skipped: 0, notes: [] };
  try {
    // Decompose with a placeholder area: the real one is decided per concept
    // by the classifier, because one upload routinely covers several subjects
    // and filing the whole file in one place is the mess this replaces.
    const raw = decompose({ title: doc.title, tag: doc.tag ?? null }, text, {
      type: "knowledge", area: "unfiled",
    });

    for (const c of raw) {
      // A header with nothing under it. Storing it adds no answer and fills
      // the review queue with nothing to decide.
      if (c.body.trim().length < SUBSTANTIVE_BODY_CHARS) { out.skipped++; continue; }
      const rendered = conceptToText(c).trim();

      const { area, confidence } = classifyByKeywords(rendered);
      const placed = area && confidence >= MIN_CONFIDENCE ? area : null;
      const filed = placeConcept(c, placed, doc);

      // Existing live concept on the same subject, if any.
      const { data } = await db().from("kb_concepts").select("*")
        .eq("path", filed.path).eq("status", "active").limit(1);
      const existing = (data ?? []).map(r => map(r as Record<string, unknown>)).map(toLibrary);

      const verdict = reconcile(filed, existing, { area: placed });

      if (verdict.action === "merge") {
        const live = existing[0];
        await db().from("kb_concepts").update({
          body: verdict.concept.body,
          tags: verdict.concept.tags,
          sources: verdict.concept.sources,
          updated_at: new Date().toISOString(),
        }).eq("path", live.path).eq("status", "active");
        out.merged++;
        continue;
      }

      await db().from("kb_concepts").insert({
        path: verdict.concept.path,
        area: placed ?? "unfiled",
        type: verdict.concept.type,
        title: verdict.concept.title,
        body: verdict.concept.body,
        tags: verdict.concept.tags,
        sources: verdict.concept.sources,
        status: verdict.concept.status,
        review_note: verdict.action === "quarantine" ? verdict.reason : null,
        confidence: confidence || null,
        document_id: doc.id,
        extra: c.extra ?? {},
      }).select();

      if (verdict.action === "publish") out.published++;
      else { out.quarantined++; out.notes.push(`${verdict.concept.path}: ${verdict.reason}`); }
    }
  } catch (err) {
    console.error("[kb] library ingest failed:", errorMessage(err));
    out.notes.push(errorMessage(err));
  }
  return out;
}

/** Re-address a decomposed concept under the area the classifier chose. */
function placeConcept(
  c: OkfConcept,
  area: string | null,
  doc: { title: string; tag?: string | null },
): LibraryConcept {
  const slug = c.path.split("/").pop()?.replace(/\.md$/, "") || conceptSlug(c.title ?? doc.title);
  const a = area ? areaBySlug(area) : null;
  return {
    path: `${area ?? "unfiled"}/${slug}.md`,
    type: a?.types[0] ?? c.type,
    title: c.title ?? slug,
    body: c.body,
    tags: c.tags ?? [],
    status: "pending",
    source: doc.title,
  };
}

const toLibrary = (c: StoredConcept): LibraryConcept => ({
  path: c.path, type: c.type, title: c.title ?? "", body: c.body,
  tags: c.tags, status: c.status, source: c.sources[0] ?? "", sources: c.sources,
});

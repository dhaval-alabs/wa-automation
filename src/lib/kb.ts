import { createHash } from "crypto";
import { replaceChunks, setDocStatus, setDocSync, listSyncableUrlDocs, matchChunks, matchChunksByTag, matchChunksText, matchChunksTextByTag, getDocument, getChunks, type KbSourceType, type KbDocument , matchConceptChunks, matchConceptChunksText } from "./store";
import { errorMessage } from "./errors";
import { aiTenantId } from "./ai-tenant";

/**
 * A business's knowledge just changed — drop its cached answers, so an
 * answer built from the old text is not served after the fact it states was
 * corrected or removed. Dynamic import: router/cache imports this module.
 *
 * `tenantId` is the business the changed DOCUMENT (or concept) belongs to.
 * The caller's business is only the fallback: a change is about the
 * knowledge, and clearing the wrong business's cache leaves the stale answer
 * live for the right one.
 */
export async function knowledgeChanged(tenantId?: string | null): Promise<void> {
  try { const { invalidateTenantCache } = await import("./router/cache"); await invalidateTenantCache(tenantId ?? aiTenantId()); }
  catch { /* best-effort — the cache only ever narrows to this business */ }
}
import { safeFetch, readCapped } from "./ssrf";

/** Largest web page a URL source may be (bytes of HTML, before extraction). */
export const URL_MAX_BYTES = 5 * 1024 * 1024;
/** Largest file a KB upload may be. */
export const KB_MAX_UPLOAD_BYTES = 20 * 1024 * 1024;
/** Most text one document may contribute (≈ 600 pages). */
export const KB_MAX_TEXT_CHARS = 1_500_000;
import { resolveModel } from "./model-allowlist";
import { genai } from "./genai";

// pdf-parse / mammoth / cheerio are loaded lazily inside the extract functions:
// they do native/global work that crashes if evaluated at module load inside a
// bundled route, and listing documents shouldn't pay to load them at all.

// Embedding dimension — MUST match the vector(768) column in 0003_kb.sql.
export const EMBED_DIM = 768;
// Allowlisted: a wrong embedding model writes vectors of a different dimension
// into the KB and silently corrupts retrieval, so this one matters beyond cost.
const EMBED_MODEL = resolveModel(process.env.GEMINI_EMBED_MODEL, "embed", "gemini-embedding-001", "env:GEMINI_EMBED_MODEL");


// Embed a batch of texts. taskType tunes the embedding for storage vs. querying.
export async function embedTexts(texts: string[], taskType: "RETRIEVAL_DOCUMENT" | "RETRIEVAL_QUERY"): Promise<number[][]> {
  if (texts.length === 0) return [];
  const out: number[][] = [];
  for (let i = 0; i < texts.length; i += 100) {
    const batch = texts.slice(i, i + 100);
    const res = await (await genai("embed")).models.embedContent({
      model: EMBED_MODEL,
      contents: batch,
      config: { taskType, outputDimensionality: EMBED_DIM },
    });
    const embeddings = res.embeddings ?? [];
    if (embeddings.length !== batch.length) throw new Error(`Embedding count mismatch: got ${embeddings.length} for ${batch.length} inputs`);
    for (const e of embeddings) {
      if (!e.values || e.values.length !== EMBED_DIM) throw new Error(`Unexpected embedding dimension: ${e.values?.length ?? 0}`);
      out.push(e.values);
    }
  }
  return out;
}

export async function embedQuery(text: string): Promise<number[]> {
  const [v] = await embedTexts([text], "RETRIEVAL_QUERY");
  return v;
}

// ── Text extraction per source type ───────────────────────────────────────────
async function extractPdf(buffer: Buffer): Promise<string> {
  // pdfjs-dist (inside pdf-parse) uses the browser `DOMMatrix` global unguarded;
  // install a Node polyfill before it loads, or some PDFs fail with
  // "DOMMatrix is not defined".
  await import("./dommatrix-polyfill");
  const { PDFParse } = await import("pdf-parse");
  const parser = new PDFParse({ data: new Uint8Array(buffer) });
  try {
    const r = await parser.getText();
    return r.text;
  } finally {
    await parser.destroy();
  }
}

async function extractDocx(buffer: Buffer): Promise<string> {
  const mammoth = await import("mammoth");
  const { value } = await mammoth.extractRawText({ buffer });
  return value;
}

async function extractUrl(url: string): Promise<string> {
  const cheerio = await import("cheerio");
  // SSRF guard: validates the URL (and redirects) resolve to a public address.
  const res = await safeFetch(url, { headers: { "User-Agent": "Mozilla/5.0 (compatible; wa-broadcaster KB ingest)" } });
  if (!res.ok) throw new Error(`Fetch failed: HTTP ${res.status}`);
  // A web page, not a binary, an archive or an endless stream — and a bounded one.
  const type = (res.headers.get("content-type") ?? "").toLowerCase();
  if (type && !/^(text\/html|application\/xhtml\+xml|text\/plain)\b/.test(type)) throw new Error(`Not a web page (content-type ${type.split(";")[0]})`);
  const html = await readCapped(res, URL_MAX_BYTES);
  const $ = cheerio.load(html);
  $("script, style, noscript, nav, header, footer, svg").remove();
  const main = $("main").text() || $("article").text() || $("body").text();
  return main.replace(/[ \t]+/g, " ").replace(/\n{3,}/g, "\n\n").trim();
}

export async function extractText(sourceType: KbSourceType, payload: { buffer?: Buffer; text?: string; url?: string }): Promise<string> {
  switch (sourceType) {
    case "pdf": return extractPdf(payload.buffer!);
    case "docx": return extractDocx(payload.buffer!);
    case "url": return extractUrl(payload.url!);
    case "text": return (payload.text ?? "").trim();
  }
}

// Flatten arbitrary JSON into readable "key: value" lines so the embedder sees
// the content, not braces and brackets. Each object becomes a block separated by
// a blank line (so the chunker keeps related fields together). Invalid JSON falls
// back to the raw text. Stored under the "text" source type (no schema change).
export function jsonToText(raw: string): string {
  let data: unknown;
  try { data = JSON.parse(raw); } catch { return raw.trim(); }
  const out: string[] = [];
  const walk = (node: unknown, key: string) => {
    if (node === null || node === undefined) return;
    if (Array.isArray(node)) {
      for (const v of node) { walk(v, key); if (v && typeof v === "object") out.push(""); }
    } else if (typeof node === "object") {
      for (const [k, v] of Object.entries(node as Record<string, unknown>)) walk(v, k);
    } else {
      out.push(`${key ? key + ": " : ""}${String(node)}`);
    }
  };
  walk(data, "");
  return out.join("\n").replace(/\n{3,}/g, "\n\n").trim();
}

// ── Chunking: heading-aware paragraph windows (~1000 chars) with overlap ──────
const TARGET = 1000;     // chars per chunk
const OVERLAP = 150;     // chars carried into the next chunk for context continuity

// A chunk plus the nearest section heading above it, so the caller can prepend a
// "[Document › Section]" context line — what stops a fees/schedule chunk from
// being applied to the wrong course.
export interface KbChunk { content: string; heading: string | null }

// Is this paragraph a SECTION HEADING (a label for what follows), not body text?
// We are deliberately conservative — only signals that are almost never real data:
//   • a markdown heading            "## Fees", "### Eligibility"
//   • a bare label line             "Fees:", "Course Duration :"  (colon, nothing after)
// A "key: value" line ("Fees: ₹50,000") is DATA and stays in the body. Anything
// flagged as a heading rides on the next chunk as its prefix, so it is never lost.
function asHeading(para: string): string | null {
  const line = para.trim();
  if (!line || line.includes("\n") || line.length > 60) return null;
  const md = line.match(/^#{1,6}\s+(.{1,58})$/);
  if (md) return md[1].trim();
  const label = line.match(/^([A-Za-z][\w &/().'+-]{1,56}):$/);   // colon, nothing after
  if (label) return label[1].trim();
  return null;
}

// Heading-aware splitter. Returns each chunk tagged with the section it falls
// under. A heading both opens a new section AND forces a chunk boundary, so one
// section's content never shares a chunk with another's.
export function chunkText(text: string): KbChunk[] {
  const clean = text.replace(/\r\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
  if (!clean) return [];
  const paras = clean.split(/\n{2,}/).map(p => p.trim()).filter(Boolean);
  const chunks: KbChunk[] = [];
  let buf = "";
  let section: string | null = null;     // the heading currently in effect
  let bufSection: string | null = null;  // the heading captured when buf started
  const flush = () => { if (buf.trim()) chunks.push({ content: buf.trim(), heading: bufSection }); };

  for (const para of paras) {
    const head = asHeading(para);
    // A heading opens a new section AND a new chunk boundary. We keep the heading
    // line in the body (normalized to "## x" so it's always re-detected) — this is
    // what lets headings survive a later reconstruct/reprocess — and also expose it
    // as the chunk's section label for the "[doc › section]" prefix.
    if (head) { flush(); buf = "## " + head; section = head; bufSection = head; continue; }

    // Oversized block (a big table or one long paragraph): split on LINE
    // boundaries so table rows / list items stay intact (never mid-row); only a
    // single monster line with no breaks is hard-split mid-char as a last resort.
    if (para.length > TARGET * 1.5) {
      flush(); buf = ""; bufSection = section;
      let sub = "";
      const flushSub = () => { if (sub.trim()) chunks.push({ content: sub.trim(), heading: section }); sub = ""; };
      for (const ln of para.split("\n")) {
        if (ln.length > TARGET * 1.5) {
          flushSub();
          for (let i = 0; i < ln.length; i += TARGET - OVERLAP) chunks.push({ content: ln.slice(i, i + TARGET), heading: section });
          continue;
        }
        if (sub.length + ln.length + 1 > TARGET && sub) { flushSub(); sub = ln; }
        else sub = sub ? sub + "\n" + ln : ln;
      }
      flushSub();
      continue;
    }

    if (buf.length + para.length + 2 > TARGET && buf) {
      flush();
      buf = buf.slice(Math.max(0, buf.length - OVERLAP)) + "\n\n" + para;   // carry overlap
      bufSection = section;
    } else {
      if (!buf) bufSection = section;
      buf = buf ? buf + "\n\n" + para : para;
    }
  }
  flush();
  return chunks;
}

// Prepend a compact context header to every chunk so BOTH the embedding and the
// model know which document/section the text came from. This is the core of the
// "brand-centric" fix — each chunk now self-identifies its course/section.
export function headeredChunks(title: string, chunks: KbChunk[]): string[] {
  const t = (title || "").trim().slice(0, 120);
  return chunks.map(c => {
    const label = c.heading ? `${t} › ${c.heading}` : t;
    return label ? `[${label}]\n\n${c.content}` : c.content;
  });
}

// ── Reconstruct original text from stored chunks (for re-processing) ───────────
// The raw source text isn't retained — only chunks are. To re-chunk an existing
// document with an improved chunker WITHOUT a re-upload, we rebuild its text from
// the stored chunks: strip the "[…]" context header we prepended, then merge out
// the per-chunk character overlap so sentences aren't duplicated.
const HEADER_PREFIX_RE = /^\[[^\]\n]{1,160}\]\n\n/;
function stripHeader(content: string): string {
  return content.replace(HEADER_PREFIX_RE, "");
}
// Append b to a, collapsing the largest suffix-of-a == prefix-of-b overlap. The
// TRUE per-chunk overlap is never more than OVERLAP (150) chars, so we cap the
// search there — capping higher lets periodic/repetitive text (e.g. a no-newline
// blob hard-split mid-char) match BEYOND the real overlap and drop real content.
// The ≥40 floor keeps a coincidental short collision from collapsing distinct text.
function mergeOverlap(a: string, b: string, maxOverlap = OVERLAP): string {
  const max = Math.min(maxOverlap, a.length, b.length);
  for (let len = max; len >= 40; len--) {
    if (a.slice(a.length - len) === b.slice(0, len)) return a + b.slice(len);
  }
  return a + "\n\n" + b;
}
export function reconstructText(chunkContents: string[]): string {
  let out = "";
  for (const raw of chunkContents) {
    const body = stripHeader(raw).trim();
    if (!body) continue;
    out = out ? mergeOverlap(out, body) : body;
  }
  return out;
}

// ── Full ingest: extract → chunk → embed → store. Updates document status. ────
export async function ingestDocument(docId: string, sourceType: KbSourceType, payload: { buffer?: Buffer; text?: string; url?: string }): Promise<void> {
  try {
    const text = await extractText(sourceType, payload);
    // Every chunk is an embedding call the business pays for, and an enormous
    // "document" is also the easiest way to flood retrieval with planted text.
    if (text.length > KB_MAX_TEXT_CHARS) {
      await setDocStatus(docId, "failed", { error: `Too much text (${text.length.toLocaleString("en-IN")} characters; the limit is ${KB_MAX_TEXT_CHARS.toLocaleString("en-IN")}). Split it into smaller documents.`, chunkCount: 0 });
      return;
    }
    const chunks = chunkText(text);
    if (chunks.length === 0) {
      await setDocStatus(docId, "failed", { error: "No extractable text found", chunkCount: 0 });
      return;
    }
    const doc = await getDocument(docId).catch(() => null);   // for the "[title › section]" header
    const contents = headeredChunks(doc?.title ?? "", chunks);
    const embeddings = await embedTexts(contents, "RETRIEVAL_DOCUMENT");
    const rows = contents.map((content, i) => ({ content, embedding: embeddings[i] }));
    const n = await replaceChunks(docId, rows);
    await setDocStatus(docId, "ready", { chunkCount: n, error: null });
    await knowledgeChanged(doc?.tenantId);
    await setDocSync(docId, sha256(text));   // baseline hash for future change detection
  } catch (err) {
    await setDocStatus(docId, "failed", { error: errorMessage(err) });
  }
}

function sha256(s: string): string { return createHash("sha256").update(s).digest("hex"); }

// Re-crawl one URL document. Re-embeds only when the fetched content differs from
// the stored hash; otherwise just stamps the sync time. Keeps the KB in step with
// the organisation's source page automatically.
export async function syncUrlDocument(doc: KbDocument): Promise<"updated" | "unchanged" | "failed"> {
  if (doc.sourceType !== "url" || !doc.sourceRef) return "failed";
  try {
    const text = await extractText("url", { url: doc.sourceRef });
    const hash = sha256(text);
    if (doc.contentHash && hash === doc.contentHash) {
      await setDocStatus(doc.id, "ready", { error: null });   // clear any prior processing/failed
      await setDocSync(doc.id, hash);
      return "unchanged";
    }
    const chunks = chunkText(text);
    if (chunks.length === 0) {
      await setDocStatus(doc.id, "failed", { error: "No extractable text found", chunkCount: 0 });
      return "failed";
    }
    const contents = headeredChunks(doc.title, chunks);
    const embeddings = await embedTexts(contents, "RETRIEVAL_DOCUMENT");
    const n = await replaceChunks(doc.id, contents.map((content, i) => ({ content, embedding: embeddings[i] })));
    await knowledgeChanged(doc.tenantId);
    await setDocStatus(doc.id, "ready", { chunkCount: n, error: null });
    await setDocSync(doc.id, hash);
    return "updated";
  } catch (err) {
    await setDocStatus(doc.id, "failed", { error: errorMessage(err) });
    return "failed";
  }
}

// Cron entry — re-crawl URL docs not synced within olderThanHours, capped per run
// to bound cost/time. Dormant (no-op) until the 0032 auto-sync columns exist.
export async function refreshDueUrlDocuments(opts: { olderThanHours?: number; max?: number } = {}): Promise<{ checked: number; updated: number; unchanged: number; failed: number }> {
  const docs = await listSyncableUrlDocs((opts.olderThanHours ?? 6) * 3600_000, opts.max ?? 3);
  let updated = 0, unchanged = 0, failed = 0;
  for (const doc of docs) {
    const r = await syncUrlDocument(doc);
    if (r === "updated") updated++; else if (r === "unchanged") unchanged++; else failed++;
  }
  return { checked: docs.length, updated, unchanged, failed };
}

// Re-chunk + re-embed an EXISTING document with the current chunker — used to roll
// an improved chunking/header strategy onto the live KB with no re-upload. URL
// docs are re-crawled (freshest source); everything else is rebuilt from its
// stored chunks. Replaces the document's chunks in place.
export async function reingestDocument(doc: KbDocument): Promise<"updated" | "failed"> {
  try {
    const text = doc.sourceType === "url" && doc.sourceRef
      ? await extractText("url", { url: doc.sourceRef })
      : reconstructText(await getChunks(doc.id));
    if (!text.trim()) {
      await setDocStatus(doc.id, "failed", { error: "Nothing to reprocess (no stored text)", chunkCount: 0 });
      return "failed";
    }
    const chunks = chunkText(text);
    if (chunks.length === 0) {
      await setDocStatus(doc.id, "failed", { error: "No extractable text found", chunkCount: 0 });
      return "failed";
    }
    const contents = headeredChunks(doc.title, chunks);
    const embeddings = await embedTexts(contents, "RETRIEVAL_DOCUMENT");
    const n = await replaceChunks(doc.id, contents.map((content, i) => ({ content, embedding: embeddings[i] })));
    await knowledgeChanged(doc.tenantId);
    await setDocStatus(doc.id, "ready", { chunkCount: n, error: null });
    await setDocSync(doc.id, sha256(text));
    return "updated";
  } catch (err) {
    await setDocStatus(doc.id, "failed", { error: errorMessage(err) });
    return "failed";
  }
}

// Retrieve top-k business-doc chunks relevant to a query. When primaryTag is set
// (a flow's masterclass etc.), strongly-matching tagged chunks lead; the rest of
// the slots fall back to the general KB — so on-topic questions are answered from
// the masterclass and off-topic ones still get an answer from the default KB.
// Cheap "does the KB actually cover this question?" probe. Embeds the query once
// and checks the single best chunk against the same relevance floor RAG uses
// (llm.ts MIN_SIMILARITY). The router calls this before letting a canned FAQ/cache
// DEFLECTION ("contact our counsellor") stand: if the KB has the answer, we defer
// to it instead. Returns the embedding so the caller can reuse it (no double cost).
/**
 * Below this cosine similarity a retrieved chunk is treated as irrelevant.
 *
 * One number, exported, because it was three: llm.ts filtered RAG context on
 * it, kbCoverage() probed on it, and hybrid retrieval dropped weak vector hits
 * on it — each a separate literal held together by a comment saying "keep in
 * sync". Tuning retrieval meant editing three places and a test, and getting
 * it wrong degraded answers silently rather than failing.
 */
export const RELEVANCE_FLOOR = 0.45;

const COVERAGE_FLOOR = RELEVANCE_FLOOR;
/**
 * Is the OKF library serving answers yet?
 *
 * An env flag rather than a migration or a column, so turning it on and
 * turning it back off are the same single action with no re-embed in between.
 * Concept vectors and document vectors both live in kb_chunks (0105) and are
 * searched by different functions (0106), so neither switch disturbs the
 * other's index — the one that is off simply goes unread.
 *
 * Strictly "true". A half-set value must read as OFF, because the failure
 * direction matters: falling back to the index that has been serving answers
 * for months is safe, and silently serving from a library nobody has reviewed
 * is not.
 */
export const libraryLive = (): boolean => (process.env.KB_LIBRARY_LIVE ?? "").trim() === "true";

/** Which index a lookup reads. Omitted means "whichever is live". */
export type KbIndex = "documents" | "concepts";
const resolveIndex = (i?: KbIndex): KbIndex => i ?? (libraryLive() ? "concepts" : "documents");

/** Vector search against the chosen index. */
// Both searches name the business explicitly (ai-tenant.ts): null — no tenant
// can be established — searches nothing.
const searchVec = (emb: number[], k: number, tag?: string | null, index?: KbIndex) => {
  const tid = aiTenantId();
  return resolveIndex(index) === "concepts"
    ? matchConceptChunks(emb, k, tag ?? null, tid)
    : (tag ? matchChunksByTag(emb, k, tag, tid) : matchChunks(emb, k, tid));
};

/** Keyword search against the chosen index. */
const searchText = (q: string, k: number, tag?: string | null, index?: KbIndex) => {
  const tid = aiTenantId();
  return resolveIndex(index) === "concepts"
    ? matchConceptChunksText(q, k, tag ?? null, tid)
    : (tag ? matchChunksTextByTag(q, k, tag, tid) : matchChunksText(q, k, tid));
};

export async function kbCoverage(query: string, embedding?: number[] | null): Promise<{ covered: boolean; top: number; embedding: number[] }> {
  const emb = embedding ?? await embedQuery(query);
  // Probing documents while answers come from concepts would report "we know
  // this" about knowledge the assistant cannot actually reach.
  const top = (await searchVec(emb, 1))[0]?.similarity ?? 0;
  return { covered: top >= COVERAGE_FLOOR, top, embedding: emb };
}

// ── Hybrid retrieval (vector + keyword, fused by RRF) ─────────────────────────
const RRF_K = 60;            // standard Reciprocal Rank Fusion constant
const VEC_FLOOR = RELEVANCE_FLOOR;   // drop weak vector hits before fusing
// The similarity a keyword match is given. It MUST stay above RELEVANCE_FLOOR:
// keyword hits are filtered by the same floor downstream, so a floor raised
// past this number does not tune retrieval — it switches the keyword half of
// hybrid retrieval off altogether, and nothing would say so. Pinned by a test.
const KW_SIM = 0.5;
const HYBRID_POOL = 20;      // candidates pulled from each retriever before fusion

// Reciprocal Rank Fusion: combine the vector list and the keyword list by RANK,
// not raw score (the two scores aren't comparable). A chunk both retrievers rank
// highly rises to the top; an exact-term match only keyword search found is still
// recovered. `similarity` carries the real cosine for a vector hit, and at least
// KW_SIM for any keyword hit, so the downstream relevance floor keeps it.
export function fuseHybrid(
  vec: { content: string; similarity: number }[],
  kw: { content: string; rank: number }[],
  k: number,
): { content: string; similarity: number }[] {
  const score = new Map<string, number>();
  const sim = new Map<string, number>();
  const bump = (content: string, rank: number) => score.set(content, (score.get(content) ?? 0) + 1 / (RRF_K + rank + 1));
  vec.forEach((c, i) => { bump(c.content, i); sim.set(c.content, c.similarity); });
  kw.forEach((c, i) => { bump(c.content, i); sim.set(c.content, Math.max(sim.get(c.content) ?? 0, KW_SIM)); });
  return [...score.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, k)
    .map(([content]) => ({ content, similarity: sim.get(content) ?? KW_SIM }));
}

export async function retrieve(
  query: string,
  k = 6,
  primaryTag?: string | null,
  /**
   * Force an index instead of following the flag. Only the evaluation harness
   * passes this: comparing the two indexes means querying both in one process,
   * which an env flag read at call time cannot express.
   */
  opts: { index?: KbIndex } = {},
): Promise<{ content: string; similarity: number }[]> {
  const index = opts.index;
  const q = (query || "").trim();
  if (!q) return [];
  const emb = await embedQuery(q);

  if (!primaryTag) {
    const [vec, kw] = await Promise.all([
      searchVec(emb, HYBRID_POOL, null, index).catch(() => []),
      searchText(q, HYBRID_POOL, null, index),
    ]);
    return fuseHybrid(vec.filter(c => c.similarity >= VEC_FLOOR), kw, k);
  }

  // A course/flow tag is set → answer EXCLUSIVELY from that course's docs so
  // another course's fees/duration/details can never bleed in. Only when the
  // tagged docs genuinely don't cover the question (neither retriever finds
  // anything) do we fall back to the general KB.
  const PRIMARY_FLOOR = 0.5;
  const [vecTag, kwTag] = await Promise.all([
    searchVec(emb, HYBRID_POOL, primaryTag, index).catch(() => []),
    searchText(q, HYBRID_POOL, primaryTag, index),
  ]);
  const vecLead = vecTag.filter(c => c.similarity >= PRIMARY_FLOOR);
  if (vecLead.length || kwTag.length) return fuseHybrid(vecLead, kwTag, k);

  const [vec, kw] = await Promise.all([
    searchVec(emb, HYBRID_POOL, null, index).catch(() => []),
    searchText(q, HYBRID_POOL, null, index),
  ]);
  return fuseHybrid(vec.filter(c => c.similarity >= VEC_FLOOR), kw, k);
}

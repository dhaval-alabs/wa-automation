// Semantic Cache — Layer 3 of the Knowledge Router. Shared by every customer
// of ONE business; every read and write names that business (0117).
// Two-step lookup: free exact-normalized-text hit first, then pgvector cosine
// similarity (one embedding call — still far cheaper than a full RAG pass).

import { db } from "@/lib/supabase";
import { embedQuery } from "@/lib/kb";
import { isMissingFunction } from "@/lib/store";
import { normalize } from "./faq";

// Paraphrase-level similarity. Below this we risk serving a wrong cached answer.
const CACHE_SIMILARITY = 0.92;

// The cache is GLOBAL across all customers, so it must only ever hold generic,
// reusable answers. An answer that names a specific person — whether as a leading
// greeting ("Hi Govind!") OR as a trailing direct-address ("…any other questions,
// Govind Kumar?") — is conversation-specific; caching it would replay one
// customer's name to everyone else (the exact "Tanvvi addressed as Govind" bug).
// We detect BOTH forms, plus (when known) the requesting/answering contact's own
// name anywhere in the text, so nothing personal is ever cached or served.
const PERSONALIZED_GREETING = /^\s*\*{0,2}\s*(?:[Hh]i+|[Hh]ello+|[Hh]ey+|[Nn]amaste|[Dd]ear)\s+[A-Z][a-zA-Z'’-]+(?:\s+[A-Z][a-zA-Z'’-]+)?\s*[,!.]/;
// A capitalised name used as direct address at the very END of the answer, after
// a comma/terminator: "…, Govind Kumar?" / "Thanks for asking, Govind!".
const TRAILING_ADDRESS = /[,!?.]\s*(?:[Hh]i+|[Hh]ello+|[Hh]ey+|[Nn]amaste|[Dd]ear)?\s*[A-Z][a-zA-Z'’-]+(?:\s+[A-Z][a-zA-Z'’-]+)?\s*[!?.]+\s*$/;
// Generic closers that legitimately END on a capitalised word — these stay
// cacheable so a normal sign-off isn't mistaken for a personal name.
const SIGNOFF = /\b(thanks|thank you|cheers|regards|welcome|best|congrats|congratulations|sincerely|hello|hi|hey|namaste|sure|okay|ok|yes|no|great|awesome|perfect|today|tomorrow|soon|here|you)\b/i;
function hasTrailingName(a: string): boolean {
  const m = a.match(TRAILING_ADDRESS);
  if (!m) return false;
  const tail = m[0].replace(/^[,!?.\s]+/, "").replace(/[!?.\s]+$/, "");
  return !SIGNOFF.test(tail);   // a generic closer ("Cheers!", "See you soon!") is fine
}
function nameInAnswer(a: string, knownName?: string | null): boolean {
  const n = (knownName ?? "").trim();
  if (n.length <= 1) return false;
  const esc = n.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`\\b${esc}\\b`, "i").test(a);
}
// `knownName` (when supplied) is the answering/requesting contact's name — catches
// mid-sentence personalisation ("Sure Govind, here are the details.") the
// structural patterns alone would miss.
export function isPersonalizedAnswer(answer: string, knownName?: string | null): boolean {
  const a = answer || "";
  return PERSONALIZED_GREETING.test(a) || hasTrailingName(a) || nameInAnswer(a, knownName);
}

async function purgeCache(id: string, tenantId: string): Promise<void> {
  try { await db().from("wa_semantic_cache").delete().eq("id", id).eq("tenant_id", tenantId); } catch { /* best-effort */ }
}

/**
 * Drop every cached answer for a business. Called whenever its knowledge base
 * changes (upload, edit, delete, re-sync): an answer cached from the old
 * content would otherwise keep being served — word for word — after the fact
 * it states was corrected or removed.
 */
export async function invalidateTenantCache(tenantId: string | null | undefined): Promise<void> {
  if (!tenantId) return;
  try { await db().from("wa_semantic_cache").delete().eq("tenant_id", tenantId); }
  catch (e) { console.error("[router] cache invalidation failed:", e instanceof Error ? e.message : "error"); }
}

// Nearest cached answers for ONE business (0117). Before 0117 is applied the
// old tenant-less function is used and each hit is checked against its row's
// owner — never served across businesses either way. Null tenant: nothing.
async function nearestCached(tenantId: string, embedding: number[]): Promise<{ id: string; answer: string; similarity: number } | null> {
  const r = await db().rpc("semantic_cache_match", { p_tenant: tenantId, query_embedding: embedding, match_count: 1 });
  if (!r.error) return ((r.data ?? []) as { id: string; answer: string; similarity: number }[])[0] ?? null;
  if (!isMissingFunction(r.error)) return null;
  const legacy = await db().rpc("match_semantic_cache", { query_embedding: embedding, match_count: 5 });
  const hits = (legacy.data ?? []) as { id: string; answer: string; similarity: number }[];
  if (legacy.error || !hits.length) return null;
  const { data, error } = await db().from("wa_semantic_cache").select("id").in("id", hits.map(h => h.id)).eq("tenant_id", tenantId);
  if (error) return null;
  const owned = new Set((data ?? []).map((x: { id: string }) => x.id));
  return hits.find(h => owned.has(h.id)) ?? null;
}

export interface CacheHit {
  id: string;
  answer: string;
  similarity: number;
  exact: boolean;
}

export interface CacheLookup {
  hit: CacheHit | null;
  embedding: number[] | null;   // returned so the RAG path can reuse it for the write
}

export async function cacheLookup(question: string, precomputed: number[] | null | undefined, requesterName: string | null | undefined, tenantId: string | null | undefined): Promise<CacheLookup> {
  const norm = normalize(question);
  if (!norm || !tenantId) return { hit: null, embedding: null };

  // Step 1 — exact normalized text (no embedding call), this business only.
  const exact = await db().from("wa_semantic_cache")
    .select("id, answer").eq("tenant_id", tenantId).eq("normalized_question", norm).maybeSingle();
  if (exact.data) {
    const ans = exact.data.answer as string;
    // Poison guard: a personalised entry (greeting/trailing name, or THIS
    // requester's own name) must not be served — drop it and fall through to RAG
    // so this customer gets a fresh, generic answer.
    if (isPersonalizedAnswer(ans, requesterName)) { void purgeCache(exact.data.id as string, tenantId); }
    else {
      void bumpHit(exact.data.id as string, tenantId);
      return { hit: { id: exact.data.id as string, answer: ans, similarity: 1, exact: true }, embedding: null };
    }
  }

  // Step 2 — vector similarity (reuse the caller's embedding when provided).
  const embedding = precomputed ?? await embedQuery(question);
  const top = await nearestCached(tenantId, embedding);
  if (top && top.similarity >= CACHE_SIMILARITY) {
    if (isPersonalizedAnswer(top.answer, requesterName)) { void purgeCache(top.id, tenantId); return { hit: null, embedding }; }
    void bumpHit(top.id, tenantId);
    return { hit: { id: top.id, answer: top.answer, similarity: top.similarity, exact: false }, embedding };
  }
  return { hit: null, embedding };
}

async function bumpHit(id: string, tenantId: string): Promise<void> {
  try {
    const { data } = await db().from("wa_semantic_cache").select("hit_count").eq("id", id).eq("tenant_id", tenantId).single();
    await db().from("wa_semantic_cache")
      .update({ hit_count: ((data?.hit_count as number) ?? 0) + 1, last_used_at: new Date().toISOString() })
      .eq("id", id).eq("tenant_id", tenantId);
  } catch { /* metrics only — never block the reply */ }
}

// Store a RAG-produced answer. Reuses the lookup's embedding when available.
export async function cacheStore(question: string, answer: string, embedding: number[] | null, source: string, knownName: string | null | undefined, tenantId: string | null | undefined): Promise<void> {
  try {
    const norm = normalize(question);
    if (!norm || !answer.trim() || !tenantId) return;
    // Never cache a name-personalised answer — the cache is shared by all customers.
    if (isPersonalizedAnswer(answer, knownName)) return;
    const emb = embedding ?? await embedQuery(question);
    // Unique on normalized_question — concurrent duplicate inserts just no-op.
    await db().from("wa_semantic_cache").upsert(
      { question, normalized_question: norm, answer, source, embedding: emb, tenant_id: tenantId },
      { onConflict: "tenant_id,normalized_question", ignoreDuplicates: true },
    );
  } catch (e) {
    console.error("[router] cacheStore failed:", e);
  }
}

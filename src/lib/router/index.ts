// Knowledge Router — orchestrates the layers that sit BEFORE the existing RAG
// pipeline. RAG (lib/llm.ts + lib/kb.ts) is untouched and remains the fallback.
//
//   message → 1. memory follow-up → 2. FAQ index → 3. semantic cache → null (caller runs RAG)
//
// On a routed answer the caller skips RAG entirely. On a miss the caller runs
// generateReply() as before and should call recordRagAnswer() with the result
// so the semantic cache warms up over time.

import { FALLBACK_REPLY, SOFT_FALLBACK, CLARIFY_REPLY, applyPersonaTone } from "@/lib/llm";
import { kbCoverage } from "@/lib/kb";
import { matchFaq } from "./faq";
import { cacheLookup, cacheStore } from "./cache";
import { loadMemory, saveMemory, resolveFollowUp, type ConvMemory } from "./memory";
import { logRouterEvent } from "./metrics";
import type { Platform } from "@/lib/channel-label";
import { isCompanyTenant } from "@/lib/ai-tenant";

// A canned answer that withholds the specifics and redirects to a human
// ("contact our admissions team", "speak to a counsellor", "we'll get back to
// you"). When one of these is about to be served BUT the knowledge base actually
// has the answer, we defer to the KB instead — the KB is the source of truth and
// a handoff is the last resort, never the default. (If the KB has nothing, the
// deflection still stands, which keeps us honest when the KB is empty.)
const DEFLECTION_RE = /\b(?:counsell?or|admissions?\s+(?:team|advisor|counsell?or|department)|(?:speak|talk|connect|chat|get\s+in\s+touch)\s+(?:to|with)\s+(?:an?\s+|our\s+|the\s+)?(?:counsell?or|advisor|team|expert|admissions|representative|executive|agent|someone)|(?:will|to)\s+reach\s+out|reach\s+out\s+to\s+you|get\s+back\s+to\s+you|contact\s+(?:our\s+team|admissions|us)|book\s+a\s+(?:free\s+)?(?:career\s+)?consultation)\b/i;
export function looksLikeDeflection(answer: string): boolean {
  return DEFLECTION_RE.test(answer || "");
}

export interface RouteResult {
  answer: string | null;
  source: "memory" | "faq" | "cache" | null;   // null → fall back to RAG
  confidence?: number;
  faqId?: number;
  queryEmbedding: number[] | null;             // reuse for the cache write after RAG
}

export function routerEnabled(): boolean {
  return process.env.KNOWLEDGE_ROUTER_ENABLED !== "false";
}

// `lookup` is the standalone question (llm.ts standaloneQuestion) — what the
// FAQ, the coverage probe and the shared cache are keyed by, so a bare "fees?"
// cannot match another course's cached answer. `message` stays the raw words:
// the memory layer recognises "tell me more", and the reply matches its language.
// `queryEmbedding`, when given, must be the embedding of the lookup.
//
// `tenantId` is the business this answer is for (ai-tenant.ts), never a value
// from the request or the model. Null — no business can be established —
// routes nothing: the caller's RAG path then also searches nothing.
//
// The FAQ and memory layers are the COMPANY's: faq.json is AnalytixLabs'
// hand-written FAQ, bundled into the app. Before the 2026-11 audit it answered
// every business's customers — another business's lead asking "what are the
// fees?" got AnalytixLabs' fees and phone numbers. They run for the company
// only; every other business starts at its own answer cache.
export async function routeMessage(p: { conversationId: string; phone: string; message: string; lookup?: string; agentId?: string | null; queryEmbedding?: number[] | null; contactName?: string | null; primaryKbTag?: string | null; platform?: Platform; tenantId: string | null }): Promise<RouteResult> {
  const t0 = Date.now();
  const lookup = p.lookup?.trim() || p.message;
  const miss: RouteResult = { answer: null, source: null, queryEmbedding: null };
  if (!routerEnabled() || !p.tenantId) return miss;
  const companyFaq = isCompanyTenant(p.tenantId);

  // FAQ/cache answers are rewritten in the agent's persona voice before sending
  // (cheap one-shot call, falls back to the raw answer on any failure).
  const toned = (answer: string) => applyPersonaTone(answer, p.message, p.agentId ?? null, p.platform ?? "whatsapp");

  let mem: ConvMemory = {};
  if (companyFaq) { try { mem = await loadMemory(p.conversationId); } catch { /* memory is best-effort */ } }

  // Layer 1 — conversation memory (follow-ups like "tell me more" on a FAQ)
  const followUp = companyFaq ? resolveFollowUp(p.message, mem) : null;
  if (followUp) {
    logRouterEvent({ event: "MEMORY_HIT", phone: p.phone, question: p.message, ref: `faq:${followUp.id}`, latencyMs: Date.now() - t0 });
    return { answer: await toned(followUp.detailedAnswer), source: "memory", faqId: followUp.id, confidence: 1, queryEmbedding: null };
  }
  logRouterEvent({ event: "MEMORY_MISS", phone: p.phone, question: p.message, latencyMs: Date.now() - t0 });

  // Layer 2 — FAQ index (in-memory, no network). The company's only.
  const faqHit = companyFaq ? matchFaq(lookup, mem.lastCategory) : null;
  if (faqHit) {
    // A deflecting FAQ answer (e.g. the "fees" entry that says "contact admissions")
    // must not shadow real KB content. If the KB covers this question, fall through
    // to RAG so the actual answer is served. The probe is only paid on the rare
    // deflection match, and reuses its embedding for the RAG cache write.
    if (looksLikeDeflection(faqHit.faq.detailedAnswer)) {
      const cov = await kbCoverage(lookup).catch(() => null);
      if (cov?.covered) {
        logRouterEvent({ event: "FAQ_DEFLECT_OVERRIDE", phone: p.phone, question: p.message, ref: `faq:${faqHit.faq.id}→kb`, score: cov.top, latencyMs: Date.now() - t0 });
        return { ...miss, queryEmbedding: cov.embedding };
      }
    }
    logRouterEvent({ event: "FAQ_MATCH", phone: p.phone, question: p.message, ref: `faq:${faqHit.faq.id}:${faqHit.tier}`, score: faqHit.confidence, latencyMs: Date.now() - t0 });
    void saveMemory(p.conversationId, { lastFaqId: faqHit.faq.id, lastCategory: faqHit.faq.category, lastIntent: faqHit.faq.intentKeywords?.[0] });
    return { answer: await toned(faqHit.faq.detailedAnswer), source: "faq", faqId: faqHit.faq.id, confidence: faqHit.confidence, queryEmbedding: null };
  }
  logRouterEvent({ event: "FAQ_MISS", phone: p.phone, question: p.message, latencyMs: Date.now() - t0 });

  // Course-scoped chats skip the shared answer cache entirely — a cached answer
  // is course-blind and could replay another course's specifics (the "Generative
  // AI lead gets Data Science fees" bleed). Go straight to the course-scoped RAG.
  if (p.primaryKbTag) {
    logRouterEvent({ event: "CACHE_MISS", phone: p.phone, question: p.message, ref: "course-scoped:skip", latencyMs: Date.now() - t0 });
    return { ...miss, queryEmbedding: p.queryEmbedding ?? null };
  }

  // Layer 3 — global semantic cache (one embedding call, no generation)
  try {
    const { hit, embedding } = await cacheLookup(lookup, p.queryEmbedding, p.contactName, p.tenantId);
    if (hit) {
      // Same guard as the FAQ layer: a previously-cached deflection must not
      // shadow KB content that now answers the question. Reuses the lookup's
      // embedding for the probe, so no extra embedding call.
      if (looksLikeDeflection(hit.answer)) {
        const cov = await kbCoverage(lookup, embedding).catch(() => null);
        if (cov?.covered) {
          logRouterEvent({ event: "CACHE_DEFLECT_OVERRIDE", phone: p.phone, question: p.message, ref: `cache:${hit.id}→kb`, score: cov.top, latencyMs: Date.now() - t0 });
          return { ...miss, queryEmbedding: embedding };
        }
      }
      logRouterEvent({ event: "CACHE_HIT", phone: p.phone, question: p.message, ref: `cache:${hit.id}${hit.exact ? ":exact" : ""}`, score: hit.similarity, latencyMs: Date.now() - t0 });
      return { answer: await toned(hit.answer), source: "cache", confidence: hit.similarity, queryEmbedding: embedding };
    }
    logRouterEvent({ event: "CACHE_MISS", phone: p.phone, question: p.message, latencyMs: Date.now() - t0 });
    return { ...miss, queryEmbedding: embedding };
  } catch (e) {
    // Cache layer down (DB/embedding hiccup) — degrade straight to RAG.
    console.error("[router] cache layer failed, falling through to RAG:", e);
    return miss;
  }
}

// Call after the RAG fallback produced a real (non-escalation) answer.
// The generic non-answers (FALLBACK_REPLY on API errors, SOFT_FALLBACK/CLARIFY on
// empty/ambiguous input) must never be cached — they would permanently shadow the
// real answer for that question. `contactName` lets cacheStore refuse a
// name-personalised answer so it can't bleed into another customer's chat.
export function recordRagAnswer(p: { phone: string; question: string; answer: string; queryEmbedding: number[] | null; contactName?: string | null; primaryKbTag?: string | null; tenantId: string | null }): void {
  logRouterEvent({ event: "RAG_USED", phone: p.phone, question: p.question });
  const a = p.answer.trim();
  if (a === FALLBACK_REPLY || a === SOFT_FALLBACK || a === CLARIFY_REPLY) return;
  // A course-scoped answer is specific to that course — never write it to the
  // shared cache, or a different course's lead could be served it.
  if (p.primaryKbTag) return;
  void cacheStore(p.question, p.answer, p.queryEmbedding, "rag", p.contactName, p.tenantId);
}

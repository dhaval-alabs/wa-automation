export const maxDuration = 60;
import { NextResponse } from "next/server";
import { generateReply, applyPersonaTone } from "@/lib/llm";
import { retrieve } from "@/lib/kb";
import { matchFaq } from "@/lib/router/faq";
import { cacheLookup } from "@/lib/router/cache";
import { routerEnabled } from "@/lib/router";
import { scoped } from "@/lib/routescope";
import { requireRoleAdmin } from "@/lib/auth";
import { aiTenantId, isCompanyTenant } from "@/lib/ai-tenant";
import { errorBody } from "@/lib/plainerror";

export const dynamic = "force-dynamic";

// POST — dry-run the assistant on a question WITHOUT sending anything on WhatsApp.
// Walks the same path as production: FAQ router → semantic cache → RAG fallback.
// Body: { question, skipRouter?, agentId? } — skipRouter forces the raw RAG
// path; agentId tests a specific AI Hub agent persona.
//
// Admins only: it spends model calls and reads the whole knowledge base. It
// never WRITES the live answer cache — a test answer is not audited, and the
// cache serves real customers.
export const POST = scoped(async (req: Request) => {
  if (!(await requireRoleAdmin())) return NextResponse.json({ error: "Admins only" }, { status: 403 });
  const tenantId = aiTenantId();
  let body: { question?: string; skipRouter?: boolean; agentId?: string };
  try { body = await req.json(); } catch { return NextResponse.json({ error: "Invalid JSON" }, { status: 400 }); }
  const question = body.question?.trim();
  if (!question) return NextResponse.json({ error: "question required" }, { status: 400 });

  try {
    if (routerEnabled() && !body.skipRouter && !body.agentId) {
      const faqHit = isCompanyTenant(tenantId) ? matchFaq(question) : null;
      if (faqHit) {
        return NextResponse.json({
          reply: await applyPersonaTone(faqHit.faq.detailedAnswer, question), escalate: false, reason: null, usedChunks: 0,
          routedBy: "faq", faqId: faqHit.faq.id, faqQuestion: faqHit.faq.question,
          confidence: Number(faqHit.confidence.toFixed(3)), tier: faqHit.tier, retrieved: [],
        });
      }
      const { hit } = await cacheLookup(question, null, null, tenantId).catch(() => ({ hit: null }));
      if (hit) {
        return NextResponse.json({
          reply: await applyPersonaTone(hit.answer, question), escalate: false, reason: null, usedChunks: 0,
          routedBy: "cache", confidence: Number(hit.similarity.toFixed(3)), retrieved: [],
        });
      }
    }

    // RAG fallback — surface the retrieval picture alongside the answer.
    const chunks = await retrieve(question, 6).catch(() => []);
    const result = await generateReply([{ role: "user", body: question }], undefined, body.agentId ?? null);
    return NextResponse.json({
      reply: result.reply,
      escalate: result.escalate,
      reason: result.reason ?? null,
      usedChunks: result.usedChunks,
      routedBy: "rag",
      retrieved: chunks.map(c => ({ similarity: Number(c.similarity.toFixed(3)), preview: c.content.slice(0, 160) })),
    });
  } catch (err) {
    return NextResponse.json({ ...errorBody(err) }, { status: 500 });
  }
});

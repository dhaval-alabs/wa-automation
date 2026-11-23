// ── Async grounding auditor (anti-hallucination L4) ──────────────────────────
// Runs AFTER the reply is already sent, so it adds ZERO latency to the customer.
// It catches what the deterministic firewall cannot: semantic / paraphrased
// fabrication that has no token signature ("best placements in India", "a job is
// guaranteed") and dropped parts of a multi-part question. A cheap one-shot LLM
// call judges whether every brand claim in the reply is entailed by the retrieved
// context. On a confident negative it FLAGS the chat for a human (never disables
// the bot) and stops that answer from warming the cache. Always fail-open — any
// error leaves the already-sent reply and the conversation untouched.
//
// Modes (GROUNDING_AUDIT): "off" → never runs. "shadow" (default) → records every
// verdict but never flags/gates, so you can measure accuracy first. "active" →
// also flags + blocks the cache on a confident hallucination.

import { genai, AUDIT_MODEL } from "../llm";
import { recordGroundingAudit, escalateConversation } from "../store";

export type AuditMode = "off" | "shadow" | "active";
export function auditMode(): AuditMode {
  const m = (process.env.GROUNDING_AUDIT || "shadow").toLowerCase();
  return m === "off" || m === "active" ? (m as AuditMode) : "shadow";
}

export interface AuditInput {
  conversationId: string;
  messageId?: string | null;
  question: string;
  reply: string;
  context: string;
  chunkSims?: number[];
  coverageBand?: string | null;
  topSim?: number | null;
  sanitizerActions?: unknown[];
}

// Returns whether the answer is safe to CACHE. Caller gates recordRagAnswer on it.
// null = audit skipped / errored → caller caches as normal (fail-open).
export interface AuditVerdict { grounded: boolean; shouldCache: boolean }

const SYSTEM = [
  "You are a strict grounding auditor for a business's customer-support bot.",
  "Given the retrieved CONTEXT, the customer's QUESTION, and the bot's REPLY, judge:",
  "1) Is every BRAND-SPECIFIC claim in the REPLY (fees, dates, durations, course names, syllabus, placements, salary/% figures, guarantees, policies, contact details) supported by the CONTEXT? Greetings, general/educational knowledge, and offers to connect the customer with the team are ALWAYS grounded — they need no context.",
  "2) Did the REPLY address every part of a multi-part QUESTION?",
  "A claim with NO support in the CONTEXT is ungrounded. When unsure, lean towards grounded=true (avoid false alarms).",
  'Respond as JSON ONLY: {"grounded": boolean, "unsupportedClaims": string[], "droppedSubquestions": string[], "confidence": number between 0 and 1}',
].join("\n");

// Skip trivial replies (greetings, acks) — nothing to fabricate, not worth a call.
function worthAuditing(reply: string): boolean {
  const r = reply.trim();
  if (r.length < 40) return false;
  return true;
}

export async function auditReply(input: AuditInput): Promise<AuditVerdict | null> {
  const mode = auditMode();
  if (mode === "off") return null;
  const reply = (input.reply || "").trim();
  const question = (input.question || "").trim();
  if (!reply || !question || !worthAuditing(reply)) return null;

  try {
    const res = await (await genai("audit")).models.generateContent({
      model: AUDIT_MODEL,
      contents: [{ role: "user", parts: [{ text: `QUESTION:\n${question}\n\nCONTEXT:\n${input.context?.trim() || "(no business context was retrieved)"}\n\nREPLY:\n${reply}` }] }],
      config: {
        systemInstruction: SYSTEM,
        responseMimeType: "application/json",
        maxOutputTokens: 512,
        thinkingConfig: { thinkingBudget: 0 },   // judging is shallow — keep it fast + cheap
      },
    });
    const parsed = JSON.parse((res.text ?? "{}").trim()) as { grounded?: boolean; unsupportedClaims?: string[]; droppedSubquestions?: string[]; confidence?: number };
    const grounded = parsed.grounded !== false;                       // fail-open: only an explicit false counts
    const confidence = typeof parsed.confidence === "number" ? parsed.confidence : 1;
    const flagged = !grounded && confidence >= 0.6;                   // confident hallucination

    const record = (g: boolean) => recordGroundingAudit({
      conversationId: input.conversationId, messageId: input.messageId, question, reply,
      coverageBand: input.coverageBand, topSim: input.topSim,
      usedChunks: input.chunkSims?.length ?? 0, chunkSims: input.chunkSims,
      grounded: g, unsupportedClaims: parsed.unsupportedClaims ?? [], droppedSubquestions: parsed.droppedSubquestions ?? [],
      sanitizerActions: input.sanitizerActions ?? [], model: AUDIT_MODEL,
    });

    if (mode === "shadow") {
      await record(grounded);                                         // observe only — record every verdict
      console.log(JSON.stringify({ tag: "grounding_audit", mode, grounded, confidence, flagged }));
      return { grounded, shouldCache: true };                         // shadow never gates the cache
    }
    // active — flag + gate only on a confident hallucination
    if (flagged) {
      await record(false);
      await escalateConversation(input.conversationId);               // flags for a human; never disables the bot
      console.log(JSON.stringify({ tag: "grounding_audit", mode, grounded: false, confidence, flagged: true, conversationId: input.conversationId }));
    }
    return { grounded: !flagged, shouldCache: !flagged };
  } catch (err) {
    console.error("[grounding-audit] failed (fail-open):", err instanceof Error ? err.message : err);
    return null;
  }
}

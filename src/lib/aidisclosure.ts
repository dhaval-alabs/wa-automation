// Telling people up front that they are talking to an AI.
//
// Before this, the AI said it was an AI only when asked (llm.ts). The EU AI Act
// (Art. 50, from 2 Aug 2026, for any EU resident a business messages),
// California's bot law and the Gulf AI-ethics guidance all expect it to be
// said without being asked. So the AI's first answer in a conversation is
// preceded by one short line, once per conversation, never again.
//
// It goes out as its OWN message, before the answer, rather than being added
// to the answer: answers are cached and replayed to other customers (the
// Knowledge Router), audited and synced to the CRM, and none of those should
// carry a line meant for one conversation's first reply.
//
// On by default for every business; the wording is editable (Settings → Who
// the AI answers). With no wording of its own, the line is in the customer's
// language (English, Arabic or Hindi), read from what they wrote.
//
// "Has the AI already spoken here?" is wa_conversations.last_ai_reply_at (0138).
// Before 0138 is applied that column doesn't exist, so the answer falls back to
// "is there any automatic message in this chat?" — which can skip the line
// after a welcome flow, but can never repeat it.

import { db } from "./supabase";
import { getSetting, setSetting, appendConvMessage, type Conversation } from "./store";
import { crmLookupsReady } from "./crmlookup";
import { optLang, type OptLang } from "./optwords";

export const AI_DISCLOSURE_SETTING = "ai_disclosure";
export const AI_DISCLOSURE_MAX = 200;

export interface AiDisclosure { enabled: boolean; text: string | null }
export const AI_DISCLOSURE_DEFAULT: AiDisclosure = { enabled: true, text: null };

export const DISCLOSURE_LINES: Record<OptLang, string> = {
  en: "You're chatting with our AI assistant. You can ask for a person at any time.",
  ar: "أنت تتحدث مع مساعدنا الآلي (ذكاء اصطناعي). يمكنك طلب التحدث مع أحد موظفينا في أي وقت.",
  hi: "आप हमारे AI सहायक से बात कर रहे हैं। आप किसी भी समय किसी व्यक्ति से बात करने के लिए कह सकते हैं।",
};

/** A stored setting, read safely: anything not explicitly off is on (the default protects people). */
export function parseAiDisclosure(raw: unknown): AiDisclosure {
  const r = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const text = typeof r.text === "string" ? r.text.replace(/\s+/g, " ").trim().slice(0, AI_DISCLOSURE_MAX) : "";
  return { enabled: r.enabled !== false, text: text || null };
}

export function validateAiDisclosure(raw: unknown): { ok: true; value: AiDisclosure } | { ok: false; error: string } {
  if (!raw || typeof raw !== "object") return { ok: false, error: "Say whether the AI introduces itself." };
  const r = raw as Record<string, unknown>;
  if (typeof r.enabled !== "boolean") return { ok: false, error: "Say whether the AI introduces itself." };
  const text = typeof r.text === "string" ? r.text.replace(/\s+/g, " ").trim() : "";
  if (text.length > AI_DISCLOSURE_MAX) return { ok: false, error: `Keep the line under ${AI_DISCLOSURE_MAX} characters.` };
  if (text && !/\bAI\b|artificial|automat|bot\b|virtual|ذكاء|آلي|एआई|स्वचालित/i.test(text)) {
    return { ok: false, error: "The line has to say it's an AI, for example “You're chatting with our AI assistant.”" };
  }
  return { ok: true, value: { enabled: r.enabled, text: text || null } };
}

export async function getAiDisclosure(): Promise<AiDisclosure> {
  return parseAiDisclosure(await getSetting<unknown>(AI_DISCLOSURE_SETTING, AI_DISCLOSURE_DEFAULT).catch(() => AI_DISCLOSURE_DEFAULT));
}
export async function setAiDisclosure(d: AiDisclosure): Promise<void> {
  await setSetting(AI_DISCLOSURE_SETTING, d);
}

/** The line to send: the business's own wording, else the default in the customer's language. */
export function disclosureLine(d: AiDisclosure, customerText: string): string {
  return d.text ?? DISCLOSURE_LINES[optLang(customerText ?? "")];
}

// Whether last_ai_reply_at exists, asked at most every 10 minutes per process.
let columnReady: { ok: boolean; at: number } | null = null;
async function lastAiColumnReady(): Promise<boolean> {
  if (columnReady && Date.now() - columnReady.at < 600_000) return columnReady.ok;
  const ok = await crmLookupsReady().catch(() => false);
  columnReady = { ok, at: Date.now() };
  return ok;
}

/** Has the AI already spoken in this conversation? Unsure → yes: the line is never repeated. */
export async function aiHasSpoken(conv: Pick<Conversation, "id" | "lastAiReplyAt">): Promise<boolean> {
  if (conv.lastAiReplyAt) return true;
  if (await lastAiColumnReady()) return false;
  try {
    const { data, error } = await db().from("wa_conv_messages").select("id")
      .eq("conversation_id", conv.id).eq("role", "assistant").eq("source", "bot").limit(1);
    if (error) return true;
    return (data ?? []).length > 0;
  } catch { return true; }
}

/**
 * Before the AI's first answer in a conversation: send the line, and keep it
 * in the chat so Live Chat shows what the customer saw. Returns the saved line
 * (the web chat puts it in its response), or null when none was due or it
 * failed. Never throws and never blocks the answer.
 */
export async function discloseBeforeFirstAnswer(
  conv: Pick<Conversation, "id" | "lastAiReplyAt" | "channelId">,
  customerText: string,
  send: (text: string) => Promise<{ ok: boolean; id?: string | null }>,
): Promise<{ body: string; id: string | null; at: string | null } | null> {
  try {
    const d = await getAiDisclosure();
    if (!d.enabled || (await aiHasSpoken(conv))) return null;
    const line = disclosureLine(d, customerText);
    const r = await send(line);
    if (!r.ok) return null;
    const saved = await appendConvMessage({ conversationId: conv.id, role: "assistant", body: line, metaId: r.id ?? null, source: "bot", channelId: conv.channelId ?? null });
    return { body: line, id: saved?.id ?? null, at: saved?.createdAt ?? null };
  } catch (e) {
    console.error("[ai_disclosure]", e instanceof Error ? e.message : e);
    return null;
  }
}

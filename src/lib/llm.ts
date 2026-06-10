import { GoogleGenAI } from "@google/genai";
import { retrieve } from "./kb";

const CHAT_MODEL = process.env.GEMINI_CHAT_MODEL || "gemini-2.5-flash";

// Below this cosine similarity, retrieved context is treated as irrelevant.
const MIN_SIMILARITY = 0.45;
const ESCALATE_TOKEN = "[[ESCALATE]]";

export const FALLBACK_REPLY =
  "Thanks for your message! A team member will get back to you shortly.";

let client: GoogleGenAI | null = null;
function genai(): GoogleGenAI {
  if (!client) {
    const apiKey = process.env.GEMINI_API_KEY;
    if (!apiKey) throw new Error("GEMINI_API_KEY not configured");
    client = new GoogleGenAI({ apiKey });
  }
  return client;
}

function systemPrompt(context: string): string {
  const base = process.env.BOT_SYSTEM_PROMPT?.trim() || [
    "You are a helpful WhatsApp assistant for a business.",
    "Reply in a warm, concise, professional tone suited to WhatsApp — short paragraphs, no markdown headings.",
    "Answer ONLY using the Business context below. Do not invent facts, prices, policies, or availability.",
    `If the answer is not in the context, or the user asks for a human/agent, or the request is a complaint or sensitive issue, reply with exactly ${ESCALATE_TOKEN} and nothing else.`,
    "Never promise anything not supported by the context. Do not give medical, legal, or financial advice.",
  ].join("\n");
  return `${base}\n\n--- Business context ---\n${context || "(no relevant context found)"}`;
}

export interface ReplyResult {
  reply: string | null;     // null when escalating
  escalate: boolean;
  reason?: string;
  usedChunks: number;
}

// Generates a grounded reply from conversation history. `history` must end with
// the user's latest message (already appended before calling this).
export async function generateReply(history: { role: "user" | "assistant"; body: string }[]): Promise<ReplyResult> {
  const lastUser = [...history].reverse().find(m => m.role === "user");
  if (!lastUser) return { reply: null, escalate: true, reason: "no user message", usedChunks: 0 };

  // Retrieve business context for the latest question.
  let chunks: { content: string; similarity: number }[] = [];
  try {
    chunks = await retrieve(lastUser.body, 6);
  } catch (err) {
    console.error("[llm] retrieve failed:", err);
  }
  const relevant = chunks.filter(c => c.similarity >= MIN_SIMILARITY);

  // No relevant knowledge → don't guess, escalate to a human.
  if (relevant.length === 0) {
    return { reply: null, escalate: true, reason: "no relevant context", usedChunks: 0 };
  }

  const context = relevant.map((c, i) => `[${i + 1}] ${c.content}`).join("\n\n");
  const contents = history.map(m => ({
    role: m.role === "assistant" ? "model" : "user",
    parts: [{ text: m.body }],
  }));

  try {
    const res = await genai().models.generateContent({
      model: CHAT_MODEL,
      contents,
      config: { systemInstruction: systemPrompt(context), maxOutputTokens: 1024 },
    });
    const text = (res.text ?? "").trim();
    if (!text || text.includes(ESCALATE_TOKEN)) {
      return { reply: null, escalate: true, reason: "model escalated", usedChunks: relevant.length };
    }
    return { reply: text, escalate: false, usedChunks: relevant.length };
  } catch (err) {
    console.error("[llm] generate failed:", err);
    // API failure → surface a safe fallback rather than nothing.
    return { reply: FALLBACK_REPLY, escalate: false, reason: "generation error (fallback)", usedChunks: relevant.length };
  }
}

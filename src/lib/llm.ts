import { GoogleGenAI, type Content, type Part } from "@google/genai";
import { resolveModel } from "./model-allowlist";
import { retrieve, RELEVANCE_FLOOR } from "./kb";
import { downloadRemoteMedia, visionInlineMime } from "./voice";
import { resolveAgent, listFunctions, toGeminiTools, executeAiFunction, isToneEnabled } from "./aihub";
import { getContactByPhone, setContactAttributes, updateContactProfile, setConversationName } from "./store";
import { readBehavior, behaviorBlock } from "./behavior";
import { syncLeadProfile } from "./leadsquared";
import { sanitizeOutbound, PUBLIC_CONTACT_EMAIL, type GroundingAction } from "./guard/sanitize";
import { channelLabel, supportsAsteriskBold, identityIsPhone, type Platform } from "./channel-label";
import { genai, isManagedAi } from "./genai";
import { conversationAiAllowed, type AiPurpose } from "./aibudget";
import { aiTenantId, isCompanyTenant } from "./ai-tenant";
import { fenceData } from "./guard/fence";
import { RUNTIME_POLICY, RUNTIME_POLICY_VERSION } from "./prompts/runtime-policy";
export { genai };
// Persona/email scrubbers now live in the shared guard module; re-exported so
// existing importers (and tests) keep resolving them from "@/lib/llm".
export { stripLeadingName, scrubContactEmails } from "./guard/sanitize";

// Every model name is filtered through the allowlist, whatever its source —
// see model-allowlist.ts. An unapproved value falls back and is logged.
const CHAT_MODEL = resolveModel(process.env.GEMINI_CHAT_MODEL, "chat", "gemini-3.5-flash", "env:GEMINI_CHAT_MODEL");
// Sales/exec briefs and other one-shot summaries run on the faster, cheaper
// "lite" model — they don't need full-flash reasoning and this roughly halves
// the wait the user sees while a brief generates.
const BRIEF_MODEL = resolveModel(process.env.GEMINI_BRIEF_MODEL, "chat", "gemini-2.5-flash-lite", "env:GEMINI_BRIEF_MODEL");
// How hard the model may THINK on a live customer reply. -1 = dynamic: it reasons
// only as much as the message needs — ~0 on a greeting, deeper on a course
// comparison or "which program fits my background". 0 disables thinking entirely
// (fastest, least intelligent — the old behaviour). Gemini 3.5 Flash thinks fast,
// so dynamic is the best intelligence/latency balance. Set
// GEMINI_CHAT_THINKING_BUDGET=0 to revert, or a positive integer to cap it.
// Parse defensively: a present-but-empty or non-numeric value must fall back to
// -1, never silently become 0 (Number("") === 0) or forward NaN into the API.
const CHAT_THINKING_BUDGET = (() => {
  const raw = process.env.GEMINI_CHAT_THINKING_BUDGET?.trim();
  const n = raw ? Number(raw) : -1;
  return Number.isFinite(n) ? n : -1;
})();

// ── Mindbird AI cost tuning (0129) ──────────────────────────────────────────
// A business on Mindbird's key spends our money, and a 3.5 Flash reply as the
// company runs it (dynamic thinking, 8 chunks) costs about Rs 1.28; capped
// thinking and 5 chunks bring it to about Rs 0.5 with the answer intact for
// ordinary questions. The company and businesses on their own key keep the
// settings above. Tunable without a deploy of code.
const MANAGED_THINKING_BUDGET = (() => {
  const raw = process.env.GEMINI_CHAT_THINKING_BUDGET_MANAGED?.trim();
  const n = raw ? Number(raw) : 256;
  return Number.isInteger(n) && n >= 0 ? n : 256;
})();
const MANAGED_TOP_K = 5;

// Below this cosine similarity, retrieved context is treated as irrelevant.
// Owned by kb.ts, which applies the same floor when probing coverage and when
// fusing hybrid results — three copies of one number is how retrieval gets
// tuned in one place and silently untuned in another.
const MIN_SIMILARITY = RELEVANCE_FLOOR;
// Above this, a single chunk is strong enough to quote specifics from confidently.
const SOLID_SIMILARITY = 0.62;

// How well the KB covers the question — graduated, not binary. A lone marginal
// chunk ('thin') is the upstream cause of fabricated specifics: the model treats
// any non-empty context as license to assert. The band lets the prompt demand
// deferral on thin evidence while staying confident on solid evidence.
export type CoverageBand = "none" | "thin" | "solid";
function coverageBand(sims: number[]): CoverageBand {
  if (!sims.length) return "none";
  const top = Math.max(...sims);
  const strong = sims.filter(s => s >= 0.55).length;
  return top >= SOLID_SIMILARITY || strong >= 2 ? "solid" : "thin";
}

// The business's approved contact details — the firewall's allow-set floor, so a
// grounded reply can surface the REAL inbox/number even when retrieval didn't
// include it. Internal defaults from env (PUBLIC_CONTACT_EMAIL); empty in SaaS
// (per-tenant). An unset value simply means "nothing extra is pre-approved".
const APPROVED_PHONES = (process.env.PUBLIC_CONTACT_PHONE || "").split(",").map(s => s.trim()).filter(Boolean);
// Those env values are the COMPANY's contact details. Another business's bot
// must never be steered to them: before the 2026-11 audit, an invented email on
// the company's domain in another business's reply was "corrected" to the
// company's inbox, and links on the company's domain were pre-approved for
// every business.
function approvedContact(): { approvedEmail?: string; approvedPhones?: string[] } {
  return isCompanyTenant(aiTenantId()) ? { approvedEmail: PUBLIC_CONTACT_EMAIL, approvedPhones: APPROVED_PHONES } : {};
}
// Sampling temperature for customer replies. Gemini's default is ~1.0; a lower
// value makes replies steadier. It does NOT make them correct — the grounding
// firewall and the audit do that work.
const CHAT_TEMPERATURE = (() => { const t = parseFloat(process.env.GEMINI_CHAT_TEMPERATURE ?? ""); return Number.isFinite(t) && t >= 0 && t <= 2 ? t : 0.4; })();

/** A reply whose firewall deferred something promised the team would confirm — so a person must be told. */
export function deferredToTeam(r: { groundingActions?: { disposition: string }[] }): boolean {
  return !!r.groundingActions?.some(a => a.disposition === "defer");
}
const ESCALATE_TOKEN = "[[ESCALATE]]";
// A genuine human-handoff / complaint signal. The model occasionally emits the
// escalate token on a benign one-word menu tap ("Fees", "Courses"), which would
// silence the bot for the whole chat. We only honour an escalation when the
// user's own words actually read like a handoff or complaint.
const HANDOFF_RE = /\b(agent|human|representative|executive|supervisor|manager|complaint|refund|cancel(led|lation)?|angry|frustrat|useless|terrible|worst|rubbish|scam|fraud|lawyer|legal|call\s*me|call\s*back|talk to|speak to|connect me|real person|customer care)\b/i;
const MAX_TOOL_ROUNDS = 3;

export const FALLBACK_REPLY =
  "Thanks for your message! A team member will get back to you shortly.";

// Sent when there's nothing grounded to answer with (empty KB, vague greeting).
// Keeps the conversation OPEN — asks for detail and offers the human path —
// instead of instantly handing off. Escalation is reserved for explicit human
// requests / complaints, so a simple "Hi" never triggers a handover.
export const SOFT_FALLBACK =
  "Thanks for reaching out! 🙂 Could you tell me a little more about what you're looking for? I'm happy to help — or just type \"agent\" anytime to reach our team.";

// Sent when a low-stakes / ambiguous one-off ("??", "ok", "huh") produced no
// usable answer (empty model reply or a transient API error). A warm nudge for
// detail is far better than a false "a team member will get back to you" promise.
export const CLARIFY_REPLY =
  "Sorry, I didn't quite get that 🙂 Could you tell me a bit more about what you're looking for?";

// A greeting / opener must ALWAYS get a warm hello — never "I didn't get that".
// The prompt makes the model greet normally; this is the safety net for when the
// model returns nothing or errors on a greeting, so a bare "hi" can never fall
// through to CLARIFY_REPLY.
export const GREETING_REPLY =
  "Hi there! 👋 Welcome — how can I help you today? 😊";
const GREETING_RE = /^\s*(?:hi+|hey+|hello+|helo+|hiya|yo+|hola|namaste|namaskar|salaam|good\s*(?:morning|afternoon|evening|day)|gm|greetings)[\s!.,]*$/i;
function isGreeting(text: string): boolean {
  return GREETING_RE.test((text || "").trim());
}
// Punctuation-only / filler / single tiny token — the kind of message that, on a
// model hiccup, should be nudged for clarity rather than handed off to a human.
const AMBIGUOUS_RE = /^(?:[?.!]+|h+u+h+|hm+|hu+|o+k+(?:ay)?|k+|ya+|yo+|he+y+|hi+|hello+|wat|wut|what\??)$/i;
function isLowStakes(text: string): boolean {
  const t = (text || "").trim();
  if (!t) return true;
  if (AMBIGUOUS_RE.test(t)) return true;
  // A very short message with NO real word (3+ letters) — pure filler like "k",
  // "yo", "..". A short but substantive token ("price?", "demo", "ROI?") is NOT
  // low-stakes: on a model hiccup it deserves the team-handoff, not a nudge.
  return t.length <= 6 && !/[A-Za-z]{3,}/.test(t) && !HANDOFF_RE.test(t);
}


// The cheap "lite" model — used for one-shot briefs and the async grounding auditor.
export const AUDIT_MODEL = BRIEF_MODEL;
// Ask your data (askdata.ts) — the chat model: it has to pick tools and dates well.
export const ASK_DATA_MODEL = CHAT_MODEL;

const sleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms));

// Gemini's shared-capacity tiers intermittently return 503 "high demand" (and
// can be slow to first token). The SDK retries 503s internally with no cap, so
// a brief request can spin for a very long time — that's the "still loading"
// the user sees. Wrap each call so it: (1) retries transient failures a few
// times (they fail fast), and (2) hard-caps each attempt so it can NEVER hang
// the UI. On give-up we throw AI_BUSY, which routes turn into a retryable msg.
type GenParams = Parameters<GoogleGenAI["models"]["generateContent"]>[0];
const TRANSIENT = /\b(429|500|503)\b|UNAVAILABLE|RESOURCE_EXHAUSTED|overloaded|high demand|deadline|timed out|timeout|AI_TIMEOUT|fetch failed|ECONNRESET|ETIMEDOUT/i;

async function generateContentResilient(purpose: AiPurpose, params: GenParams, tries = 4, perTryMs = 24000) {
  for (let attempt = 0; attempt < tries; attempt++) {
    try {
      const p = (await genai(purpose)).models.generateContent(params);
      p.catch(() => {}); // swallow if it loses the timeout race (avoids unhandled rejection)
      return await Promise.race([
        p,
        new Promise<never>((_, rej) => setTimeout(() => rej(new Error("AI_TIMEOUT")), perTryMs)),
      ]);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (/GEMINI_API_KEY/.test(msg)) throw err;                 // config error — don't retry
      if ((err as { overBudget?: boolean } | null)?.overBudget) throw err;   // out of AI credits — retrying cannot help
      if (!TRANSIENT.test(msg) || attempt === tries - 1) break;  // non-transient, or last try
      await sleep(500 * (attempt + 1));                          // 0.5s, 1s, 1.5s backoff
    }
  }
  throw new Error("AI_BUSY"); // exhausted retries / timed out — UI shows a retryable message
}

// Lightweight validator for flow `ask` nodes set to validate a city/place. Uses
// the cheap model for a yes/no classification. Best-effort: on any error it
// returns true (accept) so an AI hiccup never traps a customer mid-flow.
export async function looksLikeCity(text: string): Promise<boolean> {
  const t = (text || "").trim();
  if (t.length < 2 || t.length > 60) return false;
  try {
    const res = await generateContentResilient("classify", {
      model: BRIEF_MODEL,
      contents: [{ role: "user", parts: [{ text: `Is "${t}" a real city, town, or place name (anywhere in the world)? Answer with only "yes" or "no".` }] }],
      config: { temperature: 0, maxOutputTokens: 5, thinkingConfig: { thinkingBudget: 0 } },
    }, 2, 8000);
    return /\byes\b/i.test((res.text ?? "").trim());
  } catch {
    return true;
  }
}

// Compose a short, context-aware re-engagement nudge for a chat that has gone
// quiet (we sent the last message — often a question — and the customer never
// replied). Single-shot, NO retrieval and NO tools: the only facts allowed are
// what was already said, so the grounding firewall validates against the
// transcript itself and strips any invented price/date/email/link. The caller is
// responsible for the 24h-window + bot-enabled + opt-out gating; this only
// writes the text. Returns null when there's nothing safe to send.
export async function composeFollowup(
  history: { role: "user" | "assistant"; body: string }[],
  opts: { agentName?: string | null } = {},
): Promise<{ text: string; groundingActions: GroundingAction[] } | null> {
  const transcript = (history ?? []).filter(m => m.body?.trim()).slice(-12);
  if (!transcript.length) return null;
  const convText = transcript.map(m => `${m.role === "user" ? "Customer" : "Us"}: ${m.body.trim()}`).join("\n");
  const sys = [
    "You are the SAME business assistant continuing an existing chat — not a new conversation.",
    "The customer has gone quiet: they did not reply to your last message. Write ONE brief, warm follow-up nudge to gently re-engage them.",
    "RULES:",
    "• 1–2 short sentences. Friendly and low-pressure — never pushy, needy, or guilt-trippy.",
    "• This is a CONTINUATION: do NOT greet from scratch, do NOT open with hi/hello as if it's first contact, and NEVER introduce yourself by any name.",
    "• If your last message asked a question, gently re-offer to help with that. Otherwise, lightly check whether they have any questions.",
    "• Introduce NO new facts — no prices, fees, dates, durations, phone numbers, email addresses, links, or claims that aren't already present in the conversation above. If you have nothing specific to add, stay general ('just checking if you had any questions about …').",
    "• Reply in the SAME language the customer was using (English by default; clean Hinglish in Latin script only if they wrote Hinglish).",
    "• Output ONLY the message text — no quotes, no labels, no preamble.",
  ].join("\n");
  let res;
  try {
    res = await generateContentResilient("followup", {
      model: BRIEF_MODEL,
      contents: [{ role: "user", parts: [{ text: `${sys}\n\n--- Conversation so far ---\n${convText}\n\n--- Your follow-up nudge ---` }] }],
      config: { temperature: 0.4, maxOutputTokens: 160, thinkingConfig: { thinkingBudget: 0 } },
    }, 2, 12000);
  } catch { return null; }   // AI busy/unavailable — skip this nudge, never block the cron
  const raw = (res.text ?? "").trim().replace(/^["']+|["']+$/g, "").trim();
  if (raw.length < 2) return null;
  // Grounding firewall: the transcript is the ONLY allowed source of facts, so any
  // invented specific is stripped/deferred exactly as on the live reply path. This
  // also scrubs any accidental self-introduction by name.
  const guarded = sanitizeOutbound(raw, { agentName: opts.agentName ?? undefined, context: convText, customerText: convText, ...approvedContact() });
  const text = guarded.text.trim();
  if (text.length < 2) return null;
  return { text, groundingActions: guarded.actions };
}

// System prompt assembly: active AI Hub agent persona/constraints/product info
// (falling back to BOT_SYSTEM_PROMPT env, then a safe default) + RAG context.
function systemPrompt(context: string, agent: { persona: string; constraintsText: string; productInfo: string } | null, hasTools: boolean, profile = "", askPhone = false, haveNumber = false, behavior = "", coverage: CoverageBand = "none", platform: Platform = "whatsapp"): string {
  // The same assistant answers on WhatsApp, Instagram, Messenger and the
  // website widget. It used to introduce itself as a "WhatsApp assistant" on
  // every one of them, so an Instagram customer was told they were somewhere
  // they were not.
  const where = channelLabel(platform);
  const persona = agent?.persona?.trim() || process.env.BOT_SYSTEM_PROMPT?.trim() || [
    `You are a helpful assistant for a business, answering on ${where}.`,
    `Reply in a warm, concise, professional tone suited to ${where} — short paragraphs, no markdown headings.`,
  ].join("\n");

  const parts = [persona];
  // How strongly the knowledge base actually covers this question. Drives the
  // grounding rules: 'solid' → quote specifics confidently; 'thin' → a single
  // marginal chunk, so answer the general part but DEFER brand specifics rather
  // than over-asserting from weak evidence (the upstream cause of fabricated
  // durations/fees); 'none' → share nothing we can't ground.
  if (agent?.constraintsText?.trim()) parts.push(`--- Constraints ---\n${agent.constraintsText.trim()}`);
  if (agent?.productInfo?.trim()) parts.push(`--- Product & service information ---\n${agent.productInfo.trim()}`);
  if (profile.trim()) parts.push([
    "--- Who you're talking to (remembered from earlier) ---",
    fenceData("customer-profile", profile.trim()),
    "Greet returning customers by name and use these details. NEVER ask for information you already have here.",
  ].join("\n"));
  parts.push([
    "--- How to answer (general knowledge vs our facts) ---",
    "Be a warm, natural, genuinely helpful assistant — like a knowledgeable human teammate, never robotic. ALWAYS engage with what the customer actually said. Never reply with a bare 'I didn't understand' or 'tell me more' when you can give a real response.",
    "Decide what KIND of message this is and answer accordingly:",
    "• GREETINGS & small talk ('hi', 'hello', 'hey', 'how are you', 'thanks', 'ok'): reply warmly and naturally, say who we are in one short line, and ask how you can help. Never treat a greeting as something you 'didn't get'.",
    "• GENERAL questions about the field this business works in (how-to, explainers, comparisons, 'what is X?', 'which is better for me, X or Y?'): answer helpfully from your OWN general knowledge — concise and friendly — then gently relate it to how we can help. You do NOT need business context for these.",
    "• BRAND-SPECIFIC facts about THIS business — our products, services, plans, prices/fees, dates, timings, duration, availability, what's included, policies, offers, contact details: answer ONLY from the Business context below. Never invent, guess, or fall back on general knowledge for these specifics.",
    "• CONTACT DETAILS — share a phone number, email, or link ONLY if it appears verbatim in the Business context. NEVER invent or guess one, and never make up a department/staff address such as sales@, bookings@, or support@. If the context has no contact detail for what they ask, offer to connect them with our team rather than giving an address.",
    "• MULTI-PART questions — when the customer asks about more than one thing (e.g. fees AND duration), address EVERY part of their question. Never answer one and silently skip the other; if you can only answer some, cover those and offer to get the rest.",
    "• STAY ON THE QUESTION — answer ONLY what they asked. Do NOT volunteer a fee, price, duration, or date they didn't ask about; an unrequested specific reads as off-topic and may be withheld anyway. If they ask about duration, talk about duration — not fees.",
    "• 'WHICH OPTION IS BEST FOR ME' (which product, plan, package or service) and similar advice questions — do NOT deflect with prices or a generic line. Briefly ask 1–2 quick qualifying questions (their needs and goal), and recommend a suitable option from the Business context. This is guidance, not a brand-specific fact lookup.",
    "• NEVER REPEAT YOURSELF — do not send a message that just restates one you already sent in this chat. If the customer affirms ('yes', 'sure', 'tell me more') but you have no NEW grounded detail to add, do something DIFFERENT: ask a specific qualifying question, give the next concrete step, or offer to connect them with our team — never re-send your previous reply reworded.",
    coverage === "solid"
      ? "The Business context below HAS strong, relevant info — quote the actual specifics (numbers, names, dates) directly and confidently. But state a specific fee, duration, date, or number ONLY if you can actually SEE it in the context: if the context covers the topic yet not the exact detail asked, say you'll connect them with our team for that specific point — do NOT fill the gap from memory. Don't deflect on details the context DOES contain; offer a team member only as a helpful extra."
      : coverage === "thin"
      ? "The Business context below is THIN for this question — only a weak, partial match. Answer any GENERAL part naturally, but do NOT assert a specific price, duration, date, or policy from a single marginal chunk — it is likely a different product or service, or an unrelated detail. State only what is unmistakably present, and for the exact specifics say you'll connect them with our team. Never fabricate to fill the gap."
      : "No Business context was found for this question. Do NOT state, guess, or imply any specific product, service, price, date, or policy about us. Still answer any GENERAL part of the message naturally, and for the brand-specific part ask which product, service or detail they mean or offer to connect the team — warmly, never a canned non-answer.",
    hasTools
      ? "When you have collected the details a function needs (per its description), CALL the function. You may keep conversing when context is missing — collecting details does not require business context."
      : "",
    `If the user EXPLICITLY asks for a human/agent, or raises a complaint or sensitive issue, reply with exactly ${ESCALATE_TOKEN} and nothing else. Never escalate, go silent, or stall just because a message is short, a greeting, or vague — handle those yourself.`,
    "Never promise anything our context doesn't support. No medical, legal, or financial advice.",
  ].filter(Boolean).join("\n"));
  // Behaviour read (sentiment / journey stage / urgency) — adapts tone + next step.
  if (behavior.trim()) parts.push(behavior.trim());
  parts.push([
    `--- ${where} formatting (always) ---`,
    "• LANGUAGE — decide per message from the customer's LATEST message only, never from the conversation as a whole. DEFAULT to English: open in English, and reply in English whenever the latest message is in English OR its language is unclear (a greeting, 'ok'/'yes'/'thanks', a single word, emojis, or just numbers). Use Hindi (Devanagari), Hinglish, or another language ONLY when the customer's LATEST message is clearly written in it. If the customer SWITCHES — e.g. earlier messages were Hinglish but their latest one is in English — switch with them immediately and reply in English; likewise switch to Hinglish only when their latest message is Hinglish. Never go quiet or refuse just because a message isn't in English. If the Business context is in English, translate the relevant facts into the customer's language.",
    "• When the customer writes Hinglish (Hindi in Latin script), reply in clean Hinglish using LATIN SCRIPT ONLY — never mix Devanagari and Latin in one message. Keep every reply polished, natural and professional — never clumsy, literal, or word-for-word translated.",
    "• Keep replies under ~120 words, in short 1–2 line paragraphs.",
    // *Asterisks* are WhatsApp markup. Instagram, Messenger and the web widget
    // show them as literal characters, so asking for bold there makes the reply
    // read *like this* to the customer.
    supportsAsteriskBold(platform)
      ? "• When listing 2+ items (products, services, steps, options), put each on its own line starting with the • character. Use *asterisks* to bold key terms like product names or prices."
      : `• When listing 2+ items (products, services, steps, options), put each on its own line starting with the • character. ${where} does not support bold text — never wrap words in asterisks or underscores, they show up as literal characters. Give emphasis with word choice instead.`,
    "• When the Business context contains a relevant URL (product or service page, booking page, brochure, contact), include it as a bare link on its own line — never markdown [text](url).",
    "• Never prefix replies with your name, role, or labels (no 'SUPPORT:', no 'Maya:'). Just speak naturally.",
    "• NEVER introduce yourself by a personal name and never say 'I am <name>' / 'I'm <name>' / 'My name is <name>' / 'This is <name>'. You have NO personal name. If the persona above contains a name, IGNORE that name entirely. If asked who you are, say only that you're the business's AI assistant (you may use the business name from your context) — never a human first name.",
    "• End with one short, helpful follow-up question when it moves the conversation forward.",
  ].join("\n"));
  if (askPhone) parts.push([
    "--- Capture contact ---",
    `You don't have this person's phone number yet — on ${where} you only have their profile. If they show interest (ask about prices, availability, booking, buying, a callback, or details), politely ask once for a phone number so the team can share details or call back — e.g. "Could you share your number so our team can send you the details?" Ask at most once and never pressure them; if they decline, carry on helpfully.`,
  ].join("\n"));
  else if (haveNumber) parts.push([
    "--- Contact (already known) ---",
    `${identityIsPhone(platform)
      ? `This is a ${where} chat, so you ALREADY have this person's phone number — it is the number they are messaging from.`
      : `The team already has this person's contact details on file, and this ${where} conversation reaches them directly.`
    } NEVER ask them for their phone, mobile, or WhatsApp number, and never ask them to "share their number" for a callback or to receive details — the team can already reach them right here. Early in the conversation, if you don't already know them (check the remembered-profile block above), warmly ask ONCE for their name and city in a single short, friendly question — but NEVER block or delay answering their actual question to get it. As soon as they share their name or city, call remember_customer to save it.`,
  ].join("\n"));
  parts.push([
    "--- Product / service consistency ---",
    "If the customer has chosen or named a specific product, service, plan or course (it may be in their remembered profile above or earlier in this chat), answer ONLY about THAT one. NEVER quote a different one's price, duration, dates, or details. If you are not sure which one they mean, ask them to confirm before giving specifics — do not guess.",
  ].join("\n"));
  parts.push(RUNTIME_POLICY);
  parts.push(`--- Business context ---\n${fenceData("knowledge-base", context || "(no relevant context found)")}`);
  return parts.join("\n\n");
}

// ── Built-in customer memory ────────────────────────────────────────────────
// A tool the model can call whenever the customer reveals who they are, so we
// persist it to the contact and recognise them in any future conversation.
const MEMORY_FN = "remember_customer";
const MEMORY_DECL: { name: string; description: string; parameters: Record<string, unknown> } = {
  name: MEMORY_FN,
  description: "Save personal details the customer reveals ABOUT THEMSELVES — their own name, email, city, or interest — so you remember them next time. Call this as soon as the customer shares any of these, then continue normally. Do NOT call it for a name the customer uses to greet or address you or someone else.",
  parameters: {
    type: "OBJECT",
    properties: {
      name: { type: "STRING", description: "The customer's OWN name — only when they state it about themselves (e.g. \"I'm Riya\", \"my name is Riya\", \"this is Rohan\"). NEVER pass a name they use to greet or address you or someone else (e.g. \"Hey Maya\", \"Hi Digvijay\", \"thanks sir\") — that is not the customer's name. If unsure whether a name refers to the customer, leave it out." },
      email: { type: "STRING", description: "The customer's email address" },
      city: { type: "STRING", description: "The customer's city or location" },
      interest: { type: "STRING", description: "What the customer is interested in (course, product, topic)" },
    },
  },
};

// "Hey Digvijay!", "Hi Maya", "thanks sir Rohan" — a name the customer uses to
// GREET or ADDRESS someone is not their own name. The model occasionally misreads
// these as a self-introduction, so we drop a captured name the latest message is
// clearly addressing rather than stating.
export function nameIsAddressed(text: string, name: string): boolean {
  const n = name.trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  if (!n) return false;
  return new RegExp(`\\b(?:hey|hi+|hello+|helo|namaste|yo|dear|sir|maam|ma'?am|thanks?|thank\\s+you)\\s*[,!]?\\s+${n}\\b`, "i").test(text);
}

// `ctx.phoneIdentity` is true only when `phone` IS a phone number (WhatsApp).
// On web chat, Instagram and Messenger it is an opaque id ("web:<visitor>",
// a PSID); digits() of that can equal a real customer's number — a visitor id
// of "919876543210" would otherwise have the AI overwrite that customer's
// email and push it to the CRM. There, only the conversation name is saved.
async function rememberCustomer(phone: string, args: Record<string, unknown>, ctx: { lastUserText?: string; agentName?: string | null; existingName?: string | null; phoneIdentity?: boolean; tenantId?: string | null } = {}): Promise<void> {
  const s = (v: unknown) => (typeof v === "string" ? v.trim().slice(0, 200) : "");
  let name = s(args.name);
  const email = s(args.email), city = s(args.city), interest = s(args.interest);

  // Guard against the classic mis-capture: the customer addressing the assistant
  // ("Hey Digvijay!") saved as the customer's name. Drop a name that equals the
  // assistant's/counselor's own name, or that the latest message is addressing.
  if (name) {
    const agentName = (ctx.agentName ?? "").trim().toLowerCase();
    if (agentName && name.toLowerCase() === agentName) name = "";
    else if (ctx.lastUserText && nameIsAddressed(ctx.lastUserText, name)) name = "";
  }
  // Never let an AI guess REPLACE a name already on file (the WhatsApp profile
  // name the customer set themselves, or one an agent entered) — only fill a
  // missing one. The manual "edit" path is separate and still overwrites freely.
  if (name && (ctx.existingName ?? "").trim()) name = "";

  // Show the real name in the portal instead of "Website visitor" (web/IG/FB have
  // no contact record keyed by their opaque id).
  if (name) await setConversationName(phone, name).catch(() => undefined);
  if (!ctx.phoneIdentity || !ctx.tenantId) return;
  if (name || email) await updateContactProfile(phone, { ...(name ? { name } : {}), ...(email ? { email } : {}) }, ctx.tenantId).catch(() => undefined);
  const attrs: Record<string, string> = {};
  if (city) attrs.city = city;
  if (interest) attrs.interest = interest;
  if (Object.keys(attrs).length) await setContactAttributes(phone, attrs, ctx.tenantId).catch(() => undefined);
  // Mirror an AI-captured email/city onto the LSQ lead (same gap the flow had —
  // captured to our contact but never written to the CRM). Real phone only.
  if ((email || city) && phone.replace(/\D/g, "").length >= 10) {
    void syncLeadProfile({ phone, email: email || undefined, city: city || undefined, name: name || undefined });
  }
}

// Compact "what we already know" block for the system prompt.
function knownProfile(contact: { name?: string | null; email?: string | null; attributes?: Record<string, string> } | null): string {
  if (!contact) return "";
  const lines: string[] = [];
  if (contact.name?.trim()) lines.push(`Name: ${contact.name.trim()}`);
  if (contact.email?.trim()) lines.push(`Email: ${contact.email.trim()}`);
  for (const [k, v] of Object.entries(contact.attributes ?? {})) if (v?.trim()) lines.push(`${k}: ${v.trim()}`);
  return lines.join("\n");
}

export interface ReplyResult {
  reply: string | null;     // null when escalating
  escalate: boolean;
  reason?: string;
  usedChunks: number;
  functionCalls?: string[]; // names of AI functions executed this turn
  // Grounding metadata (success path) — for telemetry + the async semantic auditor.
  context?: string;            // the retrieved context this reply was allowed to draw from
  coverageBand?: CoverageBand; // how strongly the KB covered the question
  topSim?: number;             // best chunk similarity
  chunkSims?: number[];        // all relevant chunk similarities
  groundingActions?: GroundingAction[];  // what the firewall rewrote/stripped/deferred
  // Safe to reuse word-for-word for ANOTHER customer of the same business:
  // no tool ran, no remembered profile was in the prompt, no file was read,
  // and the firewall changed nothing. Necessary, not sufficient — the caller
  // also requires the grounding audit to pass before caching.
  cacheable?: boolean;
}

// Persona-label / self-intro scrubbing + the contact-email guard moved to
// src/lib/guard/sanitize.ts so every outbound path shares ONE chokepoint
// (sanitizeOutbound). They are re-exported above for back-compat.

// Build the text we EMBED for RAG retrieval. A clear, standalone question is used
// as-is. But a short / context-dependent follow-up — "what about the fees?", "and
// the duration?", "tell me more", "yes that one" — carries no topic on its own, so
// embedding it alone lands the search nowhere and the model answers with no
// grounding (the classic "thin reply"). For those we fuse the message with the
// last couple of USER turns so the embedding actually lands on the right course/
// section. We anchor on prior *user* turns only (never the bot's own words) so the
// query stays the customer's intent.
// A message is anaphoric/elliptical — it leans on the prior turn for its subject —
// when it OPENS with a back-reference ("and the duration?", "what about
// placements", "tell me more", "that one") or is a BARE aspect word with no
// subject of its own ("fees?", "duration", "placements?"). We fuse ONLY these
// with the single prior user turn. A self-contained question — even a short one
// like "Python course fees?" — carries its own subject and must retrieve on its
// own terms, so we must NOT fuse it (that would drift it toward the prior topic).
const FOLLOWUP_OPENER = /^(?:and|also|but|what about|how about|what if|tell me more|tell me|more|elaborate|go on|continue|that one|that|this|it|they|them|those|same|again|ok(?:ay)?|yes|yeah|yep|sure|cool)\b/i;
const BARE_ASPECT = /^(?:cost|costs|price|pricing|fees?|fee structure|duration|timing|timings|placements?|syllabus|curriculum|eligibility|scope|salary|certificate|certification|emi|discount|scholarship|details?|info|more info)\s*\??$/i;

export function retrievalQuery(history: { role: "user" | "assistant"; body: string }[]): string {
  const userTurns = history.filter(m => m.role === "user" && m.body?.trim());
  const last = userTurns[userTurns.length - 1]?.body.trim() ?? "";
  if (!last) return "";
  if (!FOLLOWUP_OPENER.test(last) && !BARE_ASPECT.test(last)) return last;   // self-contained → on its own terms
  const prev = userTurns[userTurns.length - 2]?.body.trim();
  return prev ? `${prev} ${last}`.slice(0, 400) : last;
}

// ── A follow-up, made to stand on its own ─────────────────────────────────────
//
// retrievalQuery() recognises follow-ups by English patterns, so "iski fees
// kitni hai?" (Hinglish for "what is its fee?") was searched as written — fees
// of no course in particular — and, as the raw message, keyed the shared answer
// cache, where one lead's "fees?" could replay another course's fee answer.
//
// A cheap model fills the subject in from the earlier turns. It runs only when
// there IS an earlier turn and the latest message is short or reads as a
// follow-up; never for an acknowledgement or a yes/no, which a model asked to
// "complete" will turn into a question nobody asked. Anything unusable falls
// back to retrievalQuery(), which is exactly what ran before.
const ACK_RE = /^\s*(?:ok(?:ay)?|ok+|k+|sure|fine|cool|great|nice|perfect|alright|noted|got it|done|yes|yeah|yep|yup|no|nope|nah|haan|han|ha|ji|theek hai|thik hai|th[ie]k h[ae]i|acc?ha|shukriya|dhanyavaa?d|thanks?|thank\s*you|thanku|thx|ty|bye)(?:[\s,!.]+(?:ok(?:ay)?|thanks?|thank\s*you|sir|ma'?am|mam|ji|so much|a lot|bye|great|hai))*[\s!.,🙏👍]*$/iu;
const SHORT_WORDS = 8;
const STANDALONE_MAX = 300;

function wantsRewrite(history: { role: "user" | "assistant"; body: string }[]): boolean {
  const userTurns = history.filter(m => m.role === "user" && m.body?.trim());
  if (userTurns.length < 2) return false;
  const last = userTurns[userTurns.length - 1].body.trim();
  if (isGreeting(last) || isLowStakes(last) || ACK_RE.test(last)) return false;
  return last.split(/\s+/).length <= SHORT_WORDS || FOLLOWUP_OPENER.test(last) || BARE_ASPECT.test(last);
}

export async function standaloneQuestion(history: { role: "user" | "assistant"; body: string }[]): Promise<string> {
  const fallback = retrievalQuery(history);
  if (!wantsRewrite(history)) return fallback;
  const transcript = history.filter(m => m.body?.trim()).slice(-6)
    .map(m => `${m.role === "user" ? "Customer" : "Us"}: ${m.body.trim().slice(0, 400)}`).join("\n");
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const call = (await genai("rewrite")).models.generateContent({
        model: BRIEF_MODEL,
        contents: [{ role: "user", parts: [{ text: transcript }] }],
        config: {
          systemInstruction: [
            "Rewrite the customer's LATEST message as ONE standalone question in English, for searching a knowledge base.",
            "Use the earlier messages only to fill in what the latest message refers to (the course, product or topic). Keep names of courses and products exactly as written.",
            "If the latest message already stands on its own, return it translated to English if needed, otherwise unchanged.",
            "Never add a topic the customer did not raise. Output only the question, on one line.",
          ].join("\n"),
          maxOutputTokens: 80,
          thinkingConfig: { thinkingBudget: 0 },
        },
      });
    call.catch(() => {});   // swallow if it loses the timeout race
    const res = await Promise.race([
      call,
      new Promise<never>((_, rej) => { timer = setTimeout(() => rej(new Error("standalone question timed out")), 3000); }),
    ]);
    const q = (res.text ?? "").trim();
    if (!q || q.includes("\n") || q.length > STANDALONE_MAX) return fallback;
    return q;
  } catch (err) {
    console.error("[llm] standalone question failed (using pattern query):", err instanceof Error ? err.message : err);
    return fallback;
  } finally {
    clearTimeout(timer);
  }
}

// Retrieval for a reply. Searches with the standalone question; if that comes
// back weak and the pattern query is different, tries that too and keeps
// whichever found stronger evidence — a wrong rewrite (a subject taken from the
// wrong earlier turn) can then never cost an answer the old query would have
// found. The second search only runs on a weak first one.
export async function retrieveForReply(
  history: { role: "user" | "assistant"; body: string }[],
  primaryKbTag?: string | null,
  query?: string,
  k = 8,
): Promise<{ content: string; similarity: number }[]> {
  const q = query ?? await standaloneQuestion(history);
  const best = (xs: { similarity: number }[]) => xs.reduce((m, c) => Math.max(m, c.similarity), 0);
  const first = await retrieve(q, k, primaryKbTag);
  const pattern = retrievalQuery(history);
  if (best(first) >= SOLID_SIMILARITY || !pattern || pattern === q) return first;
  const second = await retrieve(pattern, k, primaryKbTag).catch(() => []);
  return best(second) > best(first) ? second : first;
}

// Generates a grounded reply from conversation history. `history` must end with
// the user's latest message. `phone` enables function-calling attribute capture.
// `agentId` pins a specific agent (conversation routing); null → active agent.
// `primaryKbTag` scopes RAG to a flow's tagged docs first, falling back to the rest.
// `query` is the standalone question when the caller has already worked it out
// (assistant.ts does, to key the router and the cache by it); omitted, it is
// worked out here.
export async function generateReply(history: { role: "user" | "assistant"; body: string; mediaUrl?: string | null; mediaType?: string | null }[], phone?: string, agentId?: string | null, primaryKbTag?: string | null, askPhone = false, platform: Platform = "whatsapp", query?: string): Promise<ReplyResult> {
  const lastUser = [...history].reverse().find(m => m.role === "user");
  if (!lastUser) return { reply: null, escalate: true, reason: "no user message", usedChunks: 0 };

  // One chat cannot run away (0129): a bot-to-bot loop or a flood of messages
  // stops getting AI replies after AI_CONV_DAILY_LIMIT a day and goes to the
  // team, on every key. Counted here because every channel's AI reply comes
  // through this function.
  if (phone && !(await conversationAiAllowed(aiTenantId(), `${platform}:${phone}`))) {
    return { reply: null, escalate: true, reason: "daily AI reply limit for this chat reached", usedChunks: 0 };
  }
  // On Mindbird AI the reply is tuned for cost (see MANAGED_* above).
  const managed = await isManagedAi();

  // ── Inbound media (image / PDF / short video) → let the model SEE it. ──
  // Find the newest customer turns that carry a file Gemini can look at. This is
  // cheap (no network yet) so its result can gate the no-context fallback below;
  // the actual bytes are fetched later, only if we proceed to the model.
  const MEDIA_MAX = 4, MEDIA_BUDGET = 16 * 1024 * 1024;
  const mediaTurns: { idx: number; mime: string; url: string }[] = [];
  for (let i = history.length - 1; i >= 0 && mediaTurns.length < MEDIA_MAX; i--) {
    if (history[i].role !== "user" || !history[i].mediaUrl) continue;
    const mime = visionInlineMime(history[i].mediaType);
    if (mime) mediaTurns.push({ idx: i, mime, url: history[i].mediaUrl! });
  }
  const hasVisionMedia = mediaTurns.length > 0;

  // Agent persona + function tools (both optional — defaults preserve old behavior).
  const [agent, functions] = await Promise.all([
    resolveAgent(agentId).catch(() => null),
    listFunctions(true).catch(() => [] as Awaited<ReturnType<typeof listFunctions>>),
  ]);
  // Offer configured AI functions + a built-in "remember" tool so the model can
  // persist the customer's name/details. `functions` stays the configured list
  // (the no-context guard below keys off it, not the built-in tool).
  const configured = toGeminiTools(functions);
  const tools = { functionDeclarations: [...(configured?.functionDeclarations ?? []), MEMORY_DECL] };

  // Retrieve business context for the latest question. k=8 gives the model enough
  // material to synthesise an answer that spans several documents (fees in one,
  // schedule in another) rather than a thin single-chunk summary.
  let chunks: { content: string; similarity: number }[] = [];
  try {
    chunks = await retrieveForReply(history, primaryKbTag, query, managed ? MANAGED_TOP_K : 8);
  } catch (err) {
    console.error("[llm] retrieve failed:", err);
  }
  const relevant = chunks.filter(c => c.similarity >= MIN_SIMILARITY);
  const chunkSims = relevant.map(c => c.similarity);
  const topSim = chunkSims.length ? Math.max(...chunkSims) : 0;
  const coverage = coverageBand(chunkSims);

  // NOTE: we deliberately do NOT short-circuit to a canned reply when there's no
  // KB context / no agent. The grounding rules let the model greet, make small
  // talk, and answer GENERAL questions from its own knowledge while refusing to
  // invent brand-specific facts — so a plain "hi" gets a natural reply instead of
  // the old "I didn't get that". The model is always given the chance to respond.

  // What we already know about this person — injected so the AI recognises
  // returning customers and never re-asks for details already on file.
  // Only where the id IS a phone number (see rememberCustomer), and only this
  // business's contact.
  const tenantId = aiTenantId();
  const phoneIdentity = identityIsPhone(platform);
  const contact = phone && phoneIdentity && tenantId ? await getContactByPhone(phone, tenantId).catch(() => null) : null;
  const profile = knownProfile(contact);

  // Annotate weak chunks so the model sees the evidence strength inline, not just
  // a wall of equally-authoritative-looking text.
  const context = relevant.map((c, i) => `[${i + 1}${c.similarity < 0.55 ? " · weak" : ""}] ${c.content}`).join("\n\n");

  // Pull the inline bytes for the media turns we found (parallel, budget-capped),
  // re-hosted URL → base64. A failed/oversized fetch just drops that file — the
  // turn still carries its text, so the chat never breaks over a heavy attachment.
  const inlineByIdx = new Map<number, { mimeType: string; data: string }>();
  if (hasVisionMedia) {
    const dls = await Promise.all(mediaTurns.map(async t => {
      const dl = await downloadRemoteMedia(t.url).catch(() => null);
      return dl ? { idx: t.idx, mime: t.mime, data: dl.data } : null;
    }));
    let used = 0;
    for (const f of dls) {
      if (!f || used + f.data.length > MEDIA_BUDGET) continue;
      used += f.data.length;
      inlineByIdx.set(f.idx, { mimeType: f.mime, data: f.data.toString("base64") });
    }
  }
  const sawMedia = inlineByIdx.size > 0;

  const contents: Content[] = history.map((m, i) => {
    const parts: Part[] = [];
    const inline = inlineByIdx.get(i);
    if (inline) parts.push({ inlineData: inline });
    // A media-only turn carries a "[image message]" placeholder. Once the model
    // can see the file, swap it for a clear instruction; otherwise keep the real
    // text (a caption or a typed message).
    const placeholder = /^\[(image|video|document|sticker) message\]$/.test(m.body.trim());
    const body = inline && placeholder ? "(The customer sent the attached file with no caption — look at it and respond.)" : m.body;
    if (body) parts.push({ text: body });
    if (!parts.length) parts.push({ text: m.body || "" });
    return { role: m.role === "assistant" ? "model" : "user", parts };
  });

  const model = resolveModel(agent?.model, "chat", CHAT_MODEL, "wa_ai_agents.model");
  // Zero-cost behaviour read → adapts tone + next step (educate / convert / de-escalate).
  const behavior = behaviorBlock(readBehavior(history));
  const baseSystem = systemPrompt(context, agent, !!tools, profile, askPhone, !!phone && !askPhone, behavior, coverage, platform);
  const config = {
    systemInstruction: sawMedia
      ? baseSystem + "\n\nThe customer has attached one or more files (image, PDF, or video). Examine the attached file(s) and answer about what you actually see in them. Never say you cannot open, view, or access files."
      : baseSystem,
    // Dynamic thinking counts against maxOutputTokens, so a heavy reasoning pass on
    // a 1024-cap could starve the visible reply and truncate it mid-sentence. Give
    // ample headroom (replies stay short via the prompt + firewall) so the answer is
    // never cut off; tune with GEMINI_CHAT_MAX_TOKENS.
    maxOutputTokens: Math.max(512, parseInt(process.env.GEMINI_CHAT_MAX_TOKENS ?? "", 10) || 2048),
    temperature: CHAT_TEMPERATURE,
    // Dynamic thinking: the model spends reasoning only when the message needs it
    // (a greeting ≈ 0, a course comparison more). Tunable via env — set
    // GEMINI_CHAT_THINKING_BUDGET=0 to fully disable for the lowest latency.
    thinkingConfig: { thinkingBudget: managed ? MANAGED_THINKING_BUDGET : CHAT_THINKING_BUDGET },
    ...(tools ? { tools: [tools] } : {}),
  };

  try {
    let escalateViaFn = false;
    const executed: string[] = [];

    for (let round = 0; round <= MAX_TOOL_ROUNDS; round++) {
      // Resilient call: the raw SDK retries 503s with NO cap, so an overloaded
      // Gemini could spin past the function's time limit → the reply job dies
      // mid-flight, nothing is sent, and (needs_reply already cleared) the cron
      // never retries — a permanently silent chat. Bound each attempt so on
      // give-up we throw and fall through to FALLBACK_REPLY instead of hanging.
      const res = await generateContentResilient("reply", { model, contents, config }, 2, sawMedia ? 60000 : 24000);

      // Function-calling round: execute each call, feed results back, continue.
      const calls = res.functionCalls ?? [];
      if (calls.length > 0 && round < MAX_TOOL_ROUNDS) {
        contents.push({ role: "model", parts: calls.map(c => ({ functionCall: { id: c.id, name: c.name, args: c.args } })) });
        const responses = [];
        for (const c of calls) {
          if (c.name === MEMORY_FN) {
            if (phone) await rememberCustomer(phone, (c.args ?? {}) as Record<string, unknown>, { lastUserText: lastUser.body, agentName: agent?.name, existingName: contact?.name, phoneIdentity, tenantId });
            executed.push(MEMORY_FN);
            responses.push({ functionResponse: { id: c.id, name: c.name ?? "", response: { status: "saved" } } });
            continue;
          }
          const fn = functions.find(f => f.name === c.name);
          const result = fn
            ? await executeAiFunction(fn, (c.args ?? {}) as Record<string, unknown>, phone)
            : { status: "unknown function", escalate: false };
          if (result.escalate) escalateViaFn = true;
          if (fn) executed.push(fn.name);
          responses.push({ functionResponse: { id: c.id, name: c.name ?? "", response: { status: result.status } } });
        }
        contents.push({ role: "user", parts: responses });
        continue;
      }

      // Single outbound chokepoint: strip any persona label + enforce that every
      // high-risk specific (contact, price, %, duration…) traces to the retrieved
      // context or the approved contact config — else rewrite/strip/defer it.
      const customerText = history.filter(m => m.role === "user").map(m => m.body).join("\n");
      const guarded = sanitizeOutbound((res.text ?? "").trim(), { agentName: agent?.name, context, customerText, questionHint: lastUser.body, ...approvedContact() });
      const text = guarded.text;
      // Classes and dispositions only — the matched text can be a customer's
      // email or number, and logs are not where personal data belongs.
      if (guarded.actions.length) console.log(JSON.stringify({ tag: "grounding_guard", policy: RUNTIME_POLICY_VERSION, coverage, topSim: Number(topSim.toFixed(3)), actions: guarded.actions.map(a => `${a.cls}:${a.disposition}`) }));
      // Only an explicit escalate token hands off to a human. An empty model
      // reply must NOT escalate — fall back to a soft prompt instead.
      if (text.includes(ESCALATE_TOKEN)) {
        // Guard against false-positive handoffs: a mis-escalation turns the bot
        // OFF for the whole conversation (status → escalated). If the user's last
        // message is short and shows no handoff/complaint intent (e.g. a menu tap
        // like "Fees"), keep the bot active with a soft prompt instead.
        const msg = lastUser.body.trim();
        const benign = msg.split(/\s+/).length <= 3 && !HANDOFF_RE.test(msg);
        if (benign) {
          return { reply: SOFT_FALLBACK, escalate: false, reason: "escalate suppressed (benign message)", usedChunks: relevant.length, functionCalls: executed };
        }
        return { reply: null, escalate: true, reason: "model escalated", usedChunks: relevant.length, functionCalls: executed };
      }
      if (!text) {
        // A greeting always gets a warm hello; a trivial/ambiguous one-off ("??")
        // gets a clarifying nudge; otherwise a soft prompt — never a non-answer.
        const reply = isGreeting(lastUser.body) ? GREETING_REPLY : isLowStakes(lastUser.body) ? CLARIFY_REPLY : SOFT_FALLBACK;
        return { reply, escalate: false, reason: "empty model reply", usedChunks: relevant.length, functionCalls: executed };
      }
      const cacheable = executed.length === 0 && !profile.trim() && !sawMedia && guarded.actions.length === 0;
      return { reply: text, escalate: escalateViaFn, reason: escalateViaFn ? "function handoff" : undefined, usedChunks: relevant.length, functionCalls: executed, context, coverageBand: coverage, topSim, chunkSims, groundingActions: guarded.actions, cacheable };
    }
    const exhausted = isGreeting(lastUser.body) ? GREETING_REPLY : isLowStakes(lastUser.body) ? CLARIFY_REPLY : FALLBACK_REPLY;
    return { reply: exhausted, escalate: false, reason: "tool loop exhausted", usedChunks: relevant.length, functionCalls: executed };
  } catch (err) {
    console.error("[llm] generate failed:", err);
    // API failure → a warm hello for a greeting, a clarifying nudge for low-stakes
    // input, otherwise the safe team-handoff fallback. Never a false "a human will
    // reply" for a bare "??", and never "I didn't get that" for a "hi".
    const reply = isGreeting(lastUser.body) ? GREETING_REPLY : isLowStakes(lastUser.body) ? CLARIFY_REPLY : FALLBACK_REPLY;
    return { reply, escalate: false, reason: "generation error (fallback)", usedChunks: relevant.length };
  }
}

// Rewrites a factual FAQ/cache answer in the agent's persona voice, matching
// the customer's language and the agent's style rules. Facts are preserved;
// any failure (rate limit, etc.) falls back to the raw answer — never blocks.
export async function applyPersonaTone(answer: string, userMessage: string, agentId?: string | null, platform: Platform = "whatsapp"): Promise<string> {
  try {
    if (!(await isToneEnabled())) return answer;
    const agent = await resolveAgent(agentId ?? null);
    if (!agent?.persona?.trim()) return answer;

    const res = await (await genai("tone")).models.generateContent({
      model: resolveModel(agent.model, "chat", CHAT_MODEL, "wa_ai_agents.model"),
      contents: [{ role: "user", parts: [{ text: `CUSTOMER MESSAGE:\n${userMessage}\n\nFACTUAL ANSWER:\n${answer}` }] }],
      config: {
        systemInstruction: [
          agent.persona.trim(),
          agent.constraintsText?.trim() ? `--- Constraints ---\n${agent.constraintsText.trim()}` : "",
          "IMPORTANT: never introduce yourself by a personal name or say 'I am <name>' / 'I'm <name>'. You have no personal name — you are the business's AI assistant. If the persona contains a name, ignore it.",
          "--- Task ---",
          `Rewrite the FACTUAL ANSWER as your ${channelLabel(platform)} reply to the customer's message, fully in your persona and style.`,
          supportsAsteriskBold(platform) ? "" : `${channelLabel(platform)} does not render bold — never wrap words in asterisks or underscores.`,
          "Reply in the language of the customer's LATEST message, decided per message — DEFAULT to English, and switch back to English the moment their latest message is in English (even if earlier ones were Hinglish). Use Hindi/Hinglish only when their latest message clearly is. For Hinglish use Latin script ONLY — never mix Devanagari and Latin in one message. Keep it polished and professional.",
          "Keep every fact, number, name, and contact detail exactly — add NOTHING new, remove nothing essential.",
          "Preserve any URL/link EXACTLY, as a bare link (never markdown) — never drop, shorten, or alter it.",
          "Output ONLY the reply text.",
        ].filter(Boolean).join("\n\n"),
        maxOutputTokens: 512,
        thinkingConfig: { thinkingBudget: 0 },   // tone rewrite must be near-instant
      },
    });
    // Sanitize against the ORIGINAL factual answer as the allow-set: the persona
    // rewrite must not introduce an email/number/duration that wasn't in the
    // curated source (a tone pass occasionally invents a contact line).
    const text = sanitizeOutbound((res.text ?? "").trim(), { agentName: agent?.name, context: answer, customerText: userMessage, questionHint: userMessage, ...approvedContact() }).text;
    return text || answer;
  } catch (err) {
    console.error("[llm] persona tone failed (serving raw answer):", err);
    return answer;
  }
}

// ── Sales brief ───────────────────────────────────────────────────────────────
// A concise, sales-call-ready summary of one lead, generated from their chat
// history + collected details. Returns structured fields the UI renders as a card.
export interface SalesBrief {
  temperature: "hot" | "warm" | "cold";
  summary: string;
  interestedIn: string;
  intent: string;
  objections: string;
  nextStep: string;
  talkingPoints: string[];
  // What we have already told them — the bot's answers, the drips, the
  // counsellor's own messages — so the call does not repeat it.
  alreadyTold: string;
}

export async function generateSalesBrief(context: string): Promise<SalesBrief> {
  const prompt =
    `You are a sales-enablement assistant. Read the lead context below (their WhatsApp/Instagram chat, ` +
    `collected details, campaigns received, and links tapped) and produce a tight brief a salesperson can ` +
    `glance at right before calling this lead.\n\n` +
    `Rules:\n` +
    `- Be specific and grounded ONLY in the context. Never invent facts. If something is unknown, say "Unknown".\n` +
    `- "temperature": "hot" if they showed buying intent (asked price/EMI/enrolment, booked, repeated interest), ` +
    `"warm" if engaged but exploring, "cold" if barely engaged.\n` +
    `- "summary": 1-2 sentences on who they are and where they are in the journey.\n` +
    `- "interestedIn": the specific product/course/offer they care about (or "Unknown").\n` +
    `- "intent": what they're trying to do / their key questions.\n` +
    `- "objections": hesitations or blockers they voiced (or "None surfaced").\n` +
    `- "nextStep": the single best next action for the sales rep.\n` +
    `- "talkingPoints": 2-4 short bullet phrases to open or steer the call.\n` +
    `- "alreadyTold": what we have ALREADY told them (fees, dates, links, offers — from our replies and the drips), ` +
    `in one or two sentences, so the call does not repeat it. "Nothing yet" if we have told them nothing.\n` +
    `- Use the owner, hand-overs, pipeline/CRM stage and waiting time when choosing the next step — a lead ` +
    `waiting on us for hours needs a reply before anything else.\n` +
    `Return ONLY JSON: {"temperature","summary","interestedIn","intent","objections","nextStep","talkingPoints":[],"alreadyTold"}.`;

  const res = await generateContentResilient("brief", {
    model: BRIEF_MODEL,
    contents: [{ role: "user", parts: [{ text: `${prompt}\n\n--- LEAD CONTEXT ---\n${context}` }] }],
    config: { responseMimeType: "application/json", maxOutputTokens: 1024, thinkingConfig: { thinkingBudget: 0 } },
  });

  const raw = (res.text ?? "").trim().replace(/^```json\s*|\s*```$/g, "");
  let parsed: Partial<SalesBrief> = {};
  try { parsed = JSON.parse(raw) as Partial<SalesBrief>; } catch { /* fall through to defaults */ }
  const temp = parsed.temperature === "hot" || parsed.temperature === "cold" ? parsed.temperature : "warm";
  return {
    temperature: temp,
    summary: (parsed.summary ?? "").toString().trim() || "Not enough conversation yet to summarise this lead.",
    interestedIn: (parsed.interestedIn ?? "").toString().trim() || "Unknown",
    intent: (parsed.intent ?? "").toString().trim() || "Unknown",
    objections: (parsed.objections ?? "").toString().trim() || "None surfaced",
    nextStep: (parsed.nextStep ?? "").toString().trim() || "Reach out and qualify their interest.",
    talkingPoints: Array.isArray(parsed.talkingPoints) ? parsed.talkingPoints.map(t => String(t).trim()).filter(Boolean).slice(0, 4) : [],
    alreadyTold: (parsed.alreadyTold ?? "").toString().trim() || "Nothing yet",
  };
}

// ── Executive brief ───────────────────────────────────────────────────────────
// A CEO-level read of the whole platform from its metrics (this week vs last):
// overall health, what's working, what's lacking, and prioritized next steps.
export interface ExecutiveBrief {
  health: "strong" | "steady" | "at-risk";
  headline: string;
  working: string[];
  lacking: string[];
  steps: { action: string; why: string }[];
}

export async function generateExecutiveBrief(context: string): Promise<ExecutiveBrief> {
  const prompt =
    `You are a sharp growth/operations advisor briefing the CEO of a business that runs customer ` +
    `messaging across WhatsApp, Instagram, Facebook Messenger and a website live-chat widget ` +
    `(broadcasts, chatbot flows, drip sequences, an AI assistant, and a CRM). ` +
    `Read the metrics below (this week vs last week + current totals) and give a holistic, decision-ready brief.\n\n` +
    `Rules:\n` +
    `- Be specific and grounded ONLY in the numbers given. Cite the actual figures/percentages.\n` +
    `- IMPORTANT: "Messages sent" counts OUTBOUND BROADCASTS only (WhatsApp template blasts). It is NOT total ` +
    `engagement. Two-way engagement = inbound replies, AI auto-replies, and active conversations across ALL ` +
    `channels (WhatsApp, Instagram, Messenger, Website live-chat). Never say engagement has "stalled"/"stopped" ` +
    `or mark the business at-risk merely because broadcasts are zero/low when replies and active conversations ` +
    `are healthy — a business can run entirely on inbound + live chat with no broadcasts.\n` +
    `- "health": "strong" (growing + healthy rates), "steady" (flat/ok), or "at-risk" (poor delivery/read on ` +
    `broadcasts actually sent, rising opt-outs/failures/escalations, a backlog awaiting reply, or replies AND ` +
    `active conversations both collapsing).\n` +
    `- "headline": one punchy sentence summarising the state of the business this week.\n` +
    `- "working": 2-4 concrete bright spots (with numbers).\n` +
    `- "lacking": 2-4 weak/declining areas that need attention (with numbers).\n` +
    `- "steps": 2-5 prioritised, concrete actions. Each is {action, why} — the action is a specific thing to ` +
    `do in THIS platform (e.g. "re-engage the 320 contacts who read but never replied with a follow-up drip"), ` +
    `the why ties to a metric. Order by impact.\n` +
    `Return ONLY JSON: {"health","headline","working":[],"lacking":[],"steps":[{"action","why"}]}.`;

  const res = await generateContentResilient("brief", {
    model: BRIEF_MODEL,
    contents: [{ role: "user", parts: [{ text: `${prompt}\n\n--- METRICS ---\n${context}` }] }],
    config: { responseMimeType: "application/json", maxOutputTokens: 1536, thinkingConfig: { thinkingBudget: 0 } },
  });

  const raw = (res.text ?? "").trim().replace(/^```json\s*|\s*```$/g, "");
  let p: Partial<ExecutiveBrief> = {};
  try { p = JSON.parse(raw) as Partial<ExecutiveBrief>; } catch { /* defaults below */ }
  const arr = (v: unknown) => (Array.isArray(v) ? v.map(x => String(x).trim()).filter(Boolean) : []);
  return {
    health: p.health === "strong" || p.health === "at-risk" ? p.health : "steady",
    headline: (p.headline ?? "").toString().trim() || "Not enough data yet to assess this week.",
    working: arr(p.working).slice(0, 4),
    lacking: arr(p.lacking).slice(0, 4),
    steps: Array.isArray(p.steps)
      ? p.steps.map(s => ({ action: String(s?.action ?? "").trim(), why: String(s?.why ?? "").trim() })).filter(s => s.action).slice(0, 5)
      : [],
  };
}

// One-shot text transform for agent assist (tone change, translate, fix, etc).
export async function transformText(instruction: string, text: string): Promise<string> {
  const res = await (await genai("transform")).models.generateContent({
    model: CHAT_MODEL,
    contents: [{ role: "user", parts: [{ text: `${instruction}\n\nReturn ONLY the rewritten text, no preamble.\n\n--- TEXT ---\n${text}` }] }],
    config: { maxOutputTokens: 1024, thinkingConfig: { thinkingBudget: 0 } },
  });
  return (res.text ?? "").trim();
}

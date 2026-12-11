// The only Gemini models this app is allowed to spend money on.
//
// Model names reach the SDK from three places, and two of them are not code:
//
//   GEMINI_CHAT_MODEL / GEMINI_BRIEF_MODEL / GEMINI_EMBED_MODEL   env
//   wa_ai_agents.model                                            database, editable in the portal
//   the literals below                                            code
//
// So "which models can this app call?" was previously unanswerable, and anyone
// with portal access could point a reply at any model Google offers — including
// the expensive image models. In Aug 2026 the project's Gemini key was flagged
// for suspicious activity and the usage showed four Gemini 3.x models plus Nano
// Banana Pro (Gemini 3 Pro Image) burning 228K output tokens in a day. That
// traffic did not come from this app, but nothing in the app would have stopped
// it either: set wa_ai_agents.model and the spend is yours.
//
// This makes the answer explicit and enforced. Adding a model is a deliberate
// one-line change plus a deploy — which is the point of a spend control, and
// why the list is deliberately NOT env-overridable.

// Text generation: replies, briefs, personas, transforms, transcription.
// 3.5 Flash-Lite added 11 Dec 2026: Google no longer serves the 2.5 models to
// keys made after its cut-off, and points them here (modelsuccessor.ts).
const CHAT = [
  "gemini-2.5-flash",
  "gemini-2.5-flash-lite",
  "gemini-3.5-flash",
  "gemini-3.5-flash-lite",
] as const;

// Embeddings. A mismatched model here is worse than expensive: it writes
// vectors of a different dimension into the KB and silently corrupts retrieval.
const EMBED = ["gemini-embedding-001"] as const;

export const ALLOWED_CHAT_MODELS: readonly string[] = CHAT;
export const ALLOWED_EMBED_MODELS: readonly string[] = EMBED;

export type ModelKind = "chat" | "embed";

function allowed(kind: ModelKind): readonly string[] {
  return kind === "embed" ? EMBED : CHAT;
}

/**
 * Resolves a requested model to one this app may actually call.
 *
 * A disallowed model falls back to `fallback` rather than throwing. Throwing
 * would turn one bad character in a portal field into a totally silent bot,
 * which is a worse outcome than quietly using the approved model — and the
 * fallback is itself on the list, so the spend is always sanctioned. The
 * rejection is logged with a fixed tag so it can be grepped or alerted on
 * rather than passing unnoticed.
 *
 * `source` names where the value came from, so the log says whether to go fix
 * an env var or a database row.
 */
export function resolveModel(
  requested: string | null | undefined,
  kind: ModelKind,
  fallback: string,
  source: string,
): string {
  const want = (requested ?? "").trim();
  const list = allowed(kind);

  if (!want) return fallback;
  if (list.includes(want)) return want;

  console.warn(
    JSON.stringify({
      tag: "model_not_allowed",
      requested: want,
      kind,
      source,
      usedInstead: fallback,
      allowed: list,
    }),
  );
  return fallback;
}

/** True when a model may be used for `kind`. For validation at the edge (API/UI). */
export function isModelAllowed(model: string | null | undefined, kind: ModelKind = "chat"): boolean {
  const m = (model ?? "").trim();
  return m.length > 0 && allowed(kind).includes(m);
}

// ── A business's OWN key on another provider (aiproviders.ts) ───────────────
//
// The business pays its provider directly, so this list is not a spend control
// for us; it keeps the choice to models whose request shape the adapter is
// written and tested for, and whose price the spend view knows. The first
// entry is the default. LIGHT is used for the small calls (question rewrite,
// flow checks, answer checks), as Flash-Lite is on Gemini.
export const OWN_KEY_MODELS = {
  anthropic: { models: ["claude-opus-5-5", "claude-sonnet-5-5", "claude-haiku-5-5"], light: "claude-haiku-5-5" },
  openai: { models: ["gpt-5-mini", "gpt-5.1"], light: "gpt-5-mini" },
} as const;

export type OwnKeyProvider = keyof typeof OWN_KEY_MODELS;

export function isOwnKeyModel(provider: OwnKeyProvider, model: string | null | undefined): boolean {
  return (OWN_KEY_MODELS[provider].models as readonly string[]).includes((model ?? "").trim());
}

// What an AI call cost, in money.
//
// Google returns exact token counts on every response (usageMetadata). This
// prices them, so the meter counts what we are actually billed rather than a
// guess per "operation". See 0129 for why the cap is money and not calls.
//
// ── The price table ─────────────────────────────────────────────────────────
// USD per 1M tokens, Gemini API paid tier, Standard (not batch). Checked
// 23 Nov 2026 against third-party trackers; Google's own pricing page moved to
// aistudio.google.com/docs/pricing and could not be read from here, so
// re-check it before changing pack prices. Thinking tokens bill as output.
//
// An UNKNOWN model is priced as the most expensive one on the list, never as
// free: an under-count is a margin leak nobody sees, an over-count is a
// visible number somebody fixes.

export interface ModelPrice {
  input: number;      // text/image/video input
  cachedInput: number;
  output: number;     // includes thinking
  audioInput: number;
}

export const PRICES: Record<string, ModelPrice> = {
  // Audio input on 3.5 Flash was not in any source found; priced at twice
  // text, the same ratio as 2.5 Flash, until confirmed.
  "gemini-3.5-flash":      { input: 1.50, cachedInput: 0.15, output: 9.00, audioInput: 3.00 },
  // 3.5 Flash-Lite at the standard rate, from price trackers citing Google's
  // page (11 Dec 2026); audio input not found, priced at twice text as above.
  "gemini-3.5-flash-lite": { input: 0.30, cachedInput: 0.03, output: 2.50, audioInput: 0.60 },
  "gemini-2.5-flash":      { input: 0.30, cachedInput: 0.03, output: 2.50, audioInput: 1.00 },
  "gemini-2.5-flash-lite": { input: 0.10, cachedInput: 0.01, output: 0.40, audioInput: 0.30 },
  "gemini-embedding-001":  { input: 0.15, cachedInput: 0.15, output: 0,    audioInput: 0.15 },
  // A business's own key: their bill, priced only so the owner view can show
  // what it would have cost. Anthropic list prices (3 Nov 2026); Haiku 5.5's
  // cache-read rate was not listed and is taken as 10% of input like the others.
  "claude-opus-5-5":       { input: 4.00, cachedInput: 0.20, output: 20.00, audioInput: 4.00 },
  "claude-sonnet-5-5":     { input: 2.00, cachedInput: 0.10, output: 10.00, audioInput: 2.00 },
  "claude-haiku-5-5":      { input: 0.10, cachedInput: 0.01, output: 0.50,  audioInput: 0.10 },
  // OpenAI, as listed by trackers checked against OpenAI's page (Sep 2026).
  "gpt-5-mini":            { input: 0.25, cachedInput: 0.025, output: 2.00, audioInput: 0.25 },
  "gpt-5.1":               { input: 1.25, cachedInput: 0.125, output: 10.00, audioInput: 1.25 },
};

const MOST_EXPENSIVE: ModelPrice = Object.entries(PRICES)
  .filter(([m]) => m.startsWith("gemini-"))
  .map(([, p]) => p)
  .reduce((a, b) => (b.output > a.output ? b : a));

export function priceFor(model: string): { price: ModelPrice; known: boolean } {
  const p = PRICES[(model || "").trim()];
  return p ? { price: p, known: true } : { price: MOST_EXPENSIVE, known: false };
}

export interface Usage {
  inputTokens: number;    // all input, cached and audio included
  cachedTokens: number;   // of which served from Google's cache
  audioTokens: number;    // of which audio
  outputTokens: number;   // visible output + thinking
}

export const NO_USAGE: Usage = { inputTokens: 0, cachedTokens: 0, audioTokens: 0, outputTokens: 0 };

const n = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v > 0 ? Math.floor(v) : 0);

/** Token counts from a Gemini generateContent response's usageMetadata. */
export function usageFromGemini(meta: unknown): Usage {
  if (!meta || typeof meta !== "object") return NO_USAGE;
  const m = meta as Record<string, unknown>;
  const details = Array.isArray(m.promptTokensDetails) ? m.promptTokensDetails as { modality?: string; tokenCount?: number }[] : [];
  const audio = details.filter(d => String(d.modality ?? "").toUpperCase() === "AUDIO").reduce((s, d) => s + n(d.tokenCount), 0);
  const input = n(m.promptTokenCount) + n(m.toolUsePromptTokenCount);
  return {
    inputTokens: input,
    cachedTokens: Math.min(n(m.cachedContentTokenCount), input),
    audioTokens: Math.min(audio, input),
    outputTokens: n(m.candidatesTokenCount) + n(m.thoughtsTokenCount),
  };
}

/**
 * Embedding responses on the Gemini API carry no token count, so this
 * estimates from the text: about 4 characters a token, rounded up. Embeddings
 * are the cheapest thing we call (about Rs 0.001 for a question), so an
 * estimate here moves no decision.
 */
export function estimateEmbedUsage(contents: unknown): Usage {
  const texts: string[] = [];
  const walk = (c: unknown) => {
    if (typeof c === "string") texts.push(c);
    else if (Array.isArray(c)) c.forEach(walk);
    else if (c && typeof c === "object") {
      const o = c as { text?: unknown; parts?: unknown };
      if (typeof o.text === "string") texts.push(o.text);
      if (o.parts) walk(o.parts);
    }
  };
  walk(contents);
  const chars = texts.reduce((s, t) => s + t.length, 0);
  return { ...NO_USAGE, inputTokens: Math.ceil(chars / 4) };
}

/** Cost in micro-US-dollars (1e-6 USD), rounded UP so we never under-count. */
export function costMicros(model: string, u: Usage): number {
  const { price } = priceFor(model);
  const plainIn = Math.max(0, u.inputTokens - u.cachedTokens - u.audioTokens);
  // Tokens × USD-per-million = micro-USD, exactly.
  const micros = plainIn * price.input + u.cachedTokens * price.cachedInput
    + u.audioTokens * price.audioInput + u.outputTokens * price.output;
  return Math.ceil(micros);
}

// ── Rupees and credits ──────────────────────────────────────────────────────

export const DEFAULT_USD_INR = 93.5;
export const DEFAULT_CREDIT_PAISE = 60;

function envNumber(name: string, fallback: number, min: number, max: number): number {
  const raw = (process.env[name] ?? "").trim();
  if (!raw) return fallback;
  const v = Number(raw);
  // A typo must not turn a rate into 0 (free AI) or 1e9 (nothing ever allowed).
  return Number.isFinite(v) && v >= min && v <= max ? v : fallback;
}

/** Rupees per US dollar. USD_INR_RATE; a nonsense value falls back to the default. */
export function usdInrRate(): number { return envNumber("USD_INR_RATE", DEFAULT_USD_INR, 50, 200); }

/** What one AI credit is worth, in paise of real AI cost. AI_CREDIT_PAISE. */
export function creditPaise(): number { return envNumber("AI_CREDIT_PAISE", DEFAULT_CREDIT_PAISE, 10, 1000); }

export function microsToPaise(micros: number, rate = usdInrRate()): number {
  return (micros / 1e6) * rate * 100;
}

export function paiseToMicros(paise: number, rate = usdInrRate()): number {
  return Math.floor((paise / 100 / rate) * 1e6);
}

/** Credits used for a cost, to one decimal. */
export function creditsFor(micros: number, rate = usdInrRate(), perCredit = creditPaise()): number {
  return Math.round((microsToPaise(micros, rate) / perCredit) * 10) / 10;
}

/** A credit allowance as a cost ceiling in micro-USD. null = no ceiling. */
export function allowanceMicros(credits: number | null, rate = usdInrRate(), perCredit = creditPaise()): number | null {
  return credits === null ? null : paiseToMicros(credits * perCredit, rate);
}

// Older Gemini models, and the newer model to use when Google retires one for a key.
//
// Google stops serving older models to keys made after its cut-off, while
// older keys keep them:
//
//   404 NOT_FOUND "This model models/gemini-2.5-flash is no longer available
//   to new users. Please update your code to use models/gemini-3.5-flash-lite…"
//
// On 11 Dec 2026 MindBird.in saved a key made that day, and every AI reply
// failed over to the team, while Analytix Labs' older key carried on. So the
// step to the newer model is taken per key, and only when Google refuses the
// older one: moving everyone up would raise the company's bill for nothing.
//
// Each newer model must also be on the allowlist (model-allowlist.ts); the
// test for this file checks that.

/** Older model → the newer model Google points keys to. */
export const MODEL_SUCCESSOR: Readonly<Record<string, string>> = {
  "gemini-2.5-flash": "gemini-3.5-flash",
  "gemini-2.5-flash-lite": "gemini-3.5-flash-lite",
};

/**
 * The same request on the newer model, or null when there is none.
 *
 * 3.5 Flash-Lite refuses thinkingBudget 0 with 400 INVALID_ARGUMENT (tried on
 * a real key, 11 Dec), so "no thinking" becomes thinkingLevel "minimal", which
 * it accepts and which also spends no thinking tokens. Everything else is kept.
 */
export function successorRequest<P extends { model: string; config?: unknown }>(req: P): P | null {
  const next = MODEL_SUCCESSOR[(req.model ?? "").trim()];
  if (!next) return null;
  const config = req.config as { thinkingConfig?: { thinkingBudget?: unknown } } | undefined;
  const noThinking = next === "gemini-3.5-flash-lite" && config?.thinkingConfig?.thinkingBudget === 0;
  return {
    ...req,
    model: next,
    ...(noThinking ? { config: { ...config, thinkingConfig: { thinkingLevel: "minimal" } } } : {}),
  } as P;
}

/** True only for Google saying this model is no longer served to this key. */
export function isRetiredForKey(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  const status = (err as { status?: unknown }).status;
  const notFound = status === 404 || /"code":\s*404|NOT_FOUND/.test(err.message);
  return notFound && /no longer available/i.test(err.message);
}

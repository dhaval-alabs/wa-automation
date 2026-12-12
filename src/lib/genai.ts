// The Gemini client, resolved per tenant, metered per call.
//
// This is the single place a Gemini client is obtained, for replies,
// embeddings, transcription, briefs and the auditor alike. Everything about
// who pays and how much happens here, so a new AI feature is covered on the
// day it is written rather than on the day somebody remembers.
//
// ── Whose key ───────────────────────────────────────────────────────────────
//
//   the company, or no tenant (platform work) → the company's key ("company")
//   a business that saved its own key         → theirs ("own"), never capped
//   any other business                        → Mindbird's managed key
//                                               ("platform"), inside its AI
//                                               credits (aibudget.ts, 0129)
//
// ── What it cost ────────────────────────────────────────────────────────────
//
// The client handed out wraps generateContent and embedContent: after each
// call the token counts Google returned are priced (aipricing.ts) and recorded
// against the business, the model and the PURPOSE the caller declared. The
// purpose is a required argument so every call site has to say what it is
// spending on, and the owner's spend view can break cost down by feature.
//
// ── The cache ───────────────────────────────────────────────────────────────
//
// One SDK client per resolved key. Under multi-tenancy a single process-wide
// client would be a cross-tenant bug (whichever key came first would bill
// everybody), so the cache is keyed by the key itself.
import { GoogleGenAI, type GenerateContentResponse, type EmbedContentResponse } from "@google/genai";
import { readTenantSecret, UnreadableSecretError } from "./tenantsecrets";
import { currentTenantId, callerTenantId } from "./tenantstore";
import { COMPANY_TENANT_ID } from "./tenant";
import { checkAiBudget, overBudgetMessage, recordAiSpend, managedGeminiKey, type AiPurpose, type BudgetVerdict, type KeySource } from "./aibudget";
import { costMicros, estimateEmbedUsage, priceFor, usageFromGemini, type Usage } from "./aipricing";
import { asGeminiResponse, cleanChoice, modelFor, runOnProvider, statusOf, PROVIDER_SECRET, type OwnKeyProvider, type ProviderChoice } from "./aiproviders";
import { isRetiredForKey, successorRequest } from "./modelsuccessor";

const clients = new Map<string, GoogleGenAI>();
const MAX_CLIENTS = 64;
/** Per key: the older models Google has refused it (modelsuccessor.ts). Lives and is cleared with `clients`. */
const retiredFor = new Map<string, Set<string>>();

/** Raised when a business cannot use Mindbird AI right now (allowance, plan, burst, platform budget). */
export class AiBudgetError extends Error {
  readonly overBudget = true;
  constructor(message: string, readonly verdict?: BudgetVerdict) {
    super(message);
    this.name = "AiBudgetError";
  }
}

type GenParams = Parameters<GoogleGenAI["models"]["generateContent"]>[0];
type EmbedParams = Parameters<GoogleGenAI["models"]["embedContent"]>[0];

export interface MeteredGenAI {
  models: {
    generateContent(params: GenParams): Promise<GenerateContentResponse>;
    embedContent(params: EmbedParams): Promise<EmbedContentResponse>;
  };
  /** Whose key this call runs on. */
  keySource: KeySource;
}

const warnedModels = new Set<string>();

/**
 * Which business this AI call is for.
 *
 * The context tenant when isolation is on; otherwise the recorded caller
 * (tenantstore callerStore). currentTenantId() alone is null for EVERY request
 * while MINDBIRD_TENANT_DB is off, so another business's call used to look like
 * the company's: it ran on the company's own key, as keySource "company",
 * unmetered. Null only for genuine platform work with no caller at all.
 */
function aiBusiness(): string | null {
  return currentTenantId() ?? callerTenantId();
}

/** Which key, and who pays for it, in the current tenant context. */
export async function resolveGeminiKey(): Promise<{ apiKey: string; keySource: KeySource; tenantId: string | null }> {
  const tenantId = aiBusiness();
  // The business's own saved key, or — for the company and for no-tenant
  // platform work only — the deployment's key. A saved key the server can't
  // read stops here: running on the deployment's key or on Mindbird AI credits
  // instead is a switch the business never made.
  const read = await readTenantSecret("GEMINI_API_KEY");
  if (read.unreadable) throw new UnreadableSecretError("GEMINI_API_KEY");
  const stored = read.value.trim();
  if (!tenantId || tenantId === COMPANY_TENANT_ID) return { apiKey: stored, keySource: "company", tenantId };
  if (stored) return { apiKey: stored, keySource: "own", tenantId };
  return { apiKey: managedGeminiKey(), keySource: "platform", tenantId };
}

// ── Another provider (Settings > AI) ────────────────────────────────────────
//
// Text calls only. Embeddings must stay Gemini's (the knowledge base is stored
// as Gemini vectors) and transcription takes audio, so both always come
// through the Gemini path below whatever the business chose.
const GEMINI_ONLY = new Set<AiPurpose>(["embed", "voice"]);
/** Small calls run on the provider's light model, as Flash-Lite does on Gemini. */
const LIGHT = new Set<AiPurpose>(["rewrite", "classify", "audit"]);

const choiceCache = new Map<string, { at: number; choice: ProviderChoice }>();
const CHOICE_TTL_MS = 60_000;

/** The business's provider choice. Gemini on any failure: the default is never "no AI". */
export async function providerChoice(tenantId: string | null): Promise<ProviderChoice> {
  const key = tenantId ?? "-";
  const hit = choiceCache.get(key);
  if (hit && Date.now() - hit.at < CHOICE_TTL_MS) return hit.choice;
  let choice = cleanChoice(null);
  try {
    const { getSetting } = await import("./store");
    choice = cleanChoice(await getSetting<unknown>("ai_provider", null));
  } catch { /* Gemini */ }
  choiceCache.set(key, { at: Date.now(), choice });
  return choice;
}

export function clearProviderChoiceCache(): void { choiceCache.clear(); }

/** Remember that a provider refused the business's key, so Settings > AI can say so. */
async function noteProviderFailure(provider: OwnKeyProvider, status: number | null, message: string): Promise<void> {
  if (status !== 401 && status !== 403) return;
  try {
    const { setSetting } = await import("./store");
    await setSetting("ai_provider_error", { provider, status, at: new Date().toISOString(), message: message.slice(0, 200) });
  } catch { /* the reply has already failed over to the team; this is only the note */ }
}

async function ownProviderClient(purpose: AiPurpose, tenantId: string | null): Promise<MeteredGenAI | null> {
  if (GEMINI_ONLY.has(purpose)) return null;
  const choice = await providerChoice(tenantId);
  if (choice.provider === "gemini") return null;
  const provider = choice.provider;
  const read = await readTenantSecret(PROVIDER_SECRET[provider]);
  // Saved but unreadable is not "no key": falling back to Gemini would move
  // the business onto a provider (and bill) it did not choose.
  if (read.unreadable) throw new UnreadableSecretError(PROVIDER_SECRET[provider]);
  const apiKey = read.value.trim();
  if (!apiKey) {
    // Chosen but no key saved (or removed since): Gemini rather than silence.
    console.warn(JSON.stringify({ tag: "ai_provider_no_key", provider, purpose }));
    return null;
  }
  return {
    keySource: "own",
    models: {
      async generateContent(params) {
        const light = LIGHT.has(purpose) || /lite/i.test(String(params.model ?? ""));
        const model = modelFor(provider, choice.model, light);
        try {
          const r = await runOnProvider(provider, apiKey, params as never, model, light);
          const usage: Usage = { inputTokens: r.usage.inputTokens, cachedTokens: r.usage.cachedTokens, audioTokens: 0, outputTokens: r.usage.outputTokens };
          recordAiSpend({ tenantId, keySource: "own", provider, model, purpose, usage, costMicros: costMicros(model, usage) });
          return asGeminiResponse(r);
        } catch (e) {
          void noteProviderFailure(provider, statusOf(e), e instanceof Error ? e.message : String(e));
          throw e;
        }
      },
      async embedContent() {
        throw new Error("Embeddings run on Gemini only");
      },
    },
  };
}

export async function genai(purpose: AiPurpose): Promise<MeteredGenAI> {
  const other = await ownProviderClient(purpose, aiBusiness());
  if (other) return other;

  const { apiKey, keySource, tenantId } = await resolveGeminiKey();
  if (!apiKey) throw new Error("GEMINI_API_KEY not configured");

  const verdict = await checkAiBudget(tenantId, keySource);
  if (!verdict.allowed) throw new AiBudgetError(overBudgetMessage(verdict), verdict);

  let c = clients.get(apiKey);
  if (!c) {
    if (clients.size >= MAX_CLIENTS) { clients.clear(); retiredFor.clear(); }
    c = new GoogleGenAI({ apiKey });
    clients.set(apiKey, c);
  }
  const client = c;

  const meter = (model: string, usage: Usage) => {
    const { known } = priceFor(model);
    if (!known && !warnedModels.has(model)) {
      warnedModels.add(model);
      console.warn(JSON.stringify({ tag: "ai_price_unknown", model, pricedAs: "most expensive known model" }));
    }
    recordAiSpend({ tenantId, keySource, provider: "google", model, purpose, usage, costMicros: costMicros(model, usage) });
  };

  return {
    keySource,
    models: {
      async generateContent(params) {
        const run = async (p: GenParams) => {
          const res = await client.models.generateContent(p);
          meter(String(p.model), usageFromGemini((res as { usageMetadata?: unknown } | undefined)?.usageMetadata));
          return res;
        };
        // A model Google has already refused this key: straight to the newer one.
        const known = retiredFor.get(apiKey)?.has(String(params.model)) ? successorRequest(params) : null;
        if (known) return run(known);
        try {
          return await run(params);
        } catch (e) {
          const next = isRetiredForKey(e) ? successorRequest(params) : null;
          if (!next) throw e;
          const seen = retiredFor.get(apiKey) ?? new Set<string>();
          seen.add(String(params.model));
          retiredFor.set(apiKey, seen);
          console.warn(JSON.stringify({ tag: "ai_model_stepped_up", from: params.model, to: next.model, keySource, tenantId }));
          return run(next);
        }
      },
      async embedContent(params) {
        const res = await client.models.embedContent(params);
        meter(String(params.model), estimateEmbedUsage(params.contents));
        return res;
      },
    },
  };
}

export function clearGenaiClients(): void { clients.clear(); retiredFor.clear(); }

/** Is this business's AI running on Mindbird's own key (and so tuned for cost)? */
export async function isManagedAi(): Promise<boolean> {
  try {
    const tenantId = aiBusiness();
    if ((await providerChoice(tenantId)).provider !== "gemini") return false;
    return (await resolveGeminiKey()).keySource === "platform";
  } catch {
    return false;
  }
}

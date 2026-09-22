// The Gemini client, resolved per tenant.
//
// This lived three times over — llm.ts, kb.ts and voice.ts each had their own
// copy — and every copy cached ONE client for the whole process, keyed on
// nothing. Under multi-tenancy that is not an optimisation but a cross-tenant
// bug: whichever tenant made the first AI call would have its key baked in, and
// every other tenant's replies, embeddings and transcriptions would then be
// made with — and billed to — that key.
//
// One module, one cache, keyed by the resolved key. A tenant with their own
// gets their own, everyone else shares the platform's, and rotating a key
// simply produces a new client.
import { GoogleGenAI } from "@google/genai";
import { tenantSecret } from "./tenantsecrets";
import { chargeAiCall, overBudgetMessage } from "./aibudget";

// Bounded, because the key space grows with tenants and a Map that only ever
// grows is a leak. Cleared wholesale rather than evicted one at a time: these
// are cheap to rebuild, and a policy that is obviously correct beats an LRU
// nobody will re-derive later.
const clients = new Map<string, GoogleGenAI>();
const MAX_CLIENTS = 64;

/** Raised when a tenant has spent its monthly allowance of the platform's AI. */
export class AiBudgetError extends Error {
  readonly overBudget = true;
  constructor(message: string) {
    super(message);
    this.name = "AiBudgetError";
  }
}

export async function genai(): Promise<GoogleGenAI> {
  // GEMINI_API_KEY is registered with the "platform" fallback: a tenant without
  // their own uses Mindbird's, which is what already happened. Declared in
  // tenantsecrets.ts so it reads as a decision rather than an accident.
  const apiKey = await tenantSecret("GEMINI_API_KEY");
  if (!apiKey) throw new Error("GEMINI_API_KEY not configured");

  // The other half of that fallback, which was missing: somebody is paying.
  //
  // Whether this is the platform's key is decided by comparing the resolved
  // value with the environment's — the same comparison tenantSecret itself
  // made a moment ago, rather than a second lookup that could disagree with
  // the first.
  //
  // Metered HERE because this is the single place a client is obtained, for
  // replies, embeddings and transcription alike. A new AI feature is therefore
  // covered on the day it is written, not on the day somebody remembers.
  const usingPlatformKey = apiKey === (process.env.GEMINI_API_KEY ?? "").trim();
  const verdict = await chargeAiCall(usingPlatformKey);
  if (!verdict.allowed) throw new AiBudgetError(overBudgetMessage(verdict));
  let c = clients.get(apiKey);
  if (!c) {
    if (clients.size >= MAX_CLIENTS) clients.clear();
    c = new GoogleGenAI({ apiKey });
    clients.set(apiKey, c);
  }
  return c;
}

export function clearGenaiClients(): void { clients.clear(); }

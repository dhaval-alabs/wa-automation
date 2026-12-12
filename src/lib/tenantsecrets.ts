// Per-tenant integration credentials.
//
// Until now LeadSquared and Gemini each ran on one set of credentials for the
// whole platform. That is wrong in two different ways, and the difference is
// what shapes this module.
//
// LeadSquared is a data leak: one LSQ_ACCESS_KEY means every tenant's leads and
// activities push into the COMPANY's CRM account, and reads come back out of
// it. Gemini is a cost leak: one GEMINI_API_KEY means every tenant's AI is
// billed to the platform, unmetered.
//
// So the fallback is a per-secret POLICY, not a single rule:
//
//   • "company-only" — the env value IS the company's own credential, so only
//     the company may fall back to it. Every secret uses this now. LeadSquared:
//     a tenant who has not configured it has the integration switched OFF,
//     because the alternative is writing their customers into someone else's
//     CRM. Gemini (since 2026-11-18): Mindbird is a Meta Tech Provider selling a
//     subscription only, so a tenant brings their own key and pays Google
//     directly; without one their AI is off and chats wait for a person.
//
//   • "platform" — when a tenant has not set their own, use the platform's.
//     Kept as an option for a future secret that is genuinely ours to give, but
//     nothing uses it today. It was the policy for Gemini until 2026-11-18.
import { createCipheriv, createDecipheriv, randomBytes } from "crypto";
import { deriveKey, TENANT_SECRET_KEY_INFO } from "./keys";
import { db } from "./supabase";
import { COMPANY_TENANT_ID } from "./tenant";
import { currentTenantId, callerTenantId } from "./tenantstore";

export type Fallback = "platform" | "company-only";

export interface SecretDef {
  key: string;
  env: string;
  fallback: Fallback;
  label: string;
  /** Shown in the portal. Never the value. */
  hint: string;
  /** Where the portal asks for it: Integrations → LeadSquared, or Settings → AI keys. */
  group: "leadsquared" | "ai";
}

// The secrets a tenant may configure. A registry rather than free-form keys so
// that "which credentials does a tenant own, and what happens if they have not
// set one?" has an answer that can be read, tested and rendered.
export const SECRETS: SecretDef[] = [
  { key: "LSQ_ACCESS_KEY", env: "LSQ_ACCESS_KEY", fallback: "company-only", group: "leadsquared",
    label: "LeadSquared access key", hint: "LSQ → My Profile → Settings → API and Webhooks" },
  { key: "LSQ_SECRET_KEY", env: "LSQ_SECRET_KEY", fallback: "company-only", group: "leadsquared",
    label: "LeadSquared secret key", hint: "Issued alongside the access key" },
  { key: "LSQ_API_HOST", env: "LSQ_API_HOST", fallback: "company-only", group: "leadsquared",
    label: "LeadSquared API host", hint: "e.g. https://api-in21.leadsquared.com" },
  // company-only: the DEPLOYMENT's key is the company's own and never reaches
  // another business. A business without its own key is not left without AI
  // any more (0129): genai.ts gives it Mindbird's managed key, inside its plan's
  // AI credits. Saving a key here switches that business to its own bill.
  { key: "GEMINI_API_KEY", env: "GEMINI_API_KEY", fallback: "company-only", group: "ai",
    label: "Gemini API key (optional)", hint: "Leave empty to use Mindbird AI, which comes with your plan's monthly AI credits. Add your own key to have Google bill you directly with no credit limit. Get one at aistudio.google.com/apikey" },
  // Another provider, chosen in Settings > AI (aiproviders.ts). The business's
  // own account, billed by that provider; never a deployment fallback.
  { key: "AI_ANTHROPIC_API_KEY", env: "AI_ANTHROPIC_API_KEY", fallback: "company-only", group: "ai",
    label: "Anthropic API key (optional)", hint: "To run your AI replies on Claude instead of Mindbird AI. Anthropic bills you directly. Choose the model in Settings > AI." },
  { key: "AI_OPENAI_API_KEY", env: "AI_OPENAI_API_KEY", fallback: "company-only", group: "ai",
    label: "OpenAI API key (optional)", hint: "To run your AI replies on GPT instead of Mindbird AI. OpenAI bills you directly. Choose the model in Settings > AI." },
];

export const SECRET_BY_KEY = new Map(SECRETS.map(s => [s.key, s]));

// ── Encryption ───────────────────────────────────────────────────────────────
// AES-256-GCM under its own HKDF label, so a database backup does not hand over
// every customer's CRM credentials, and so this key cannot decrypt a 2FA secret.

export function encryptValue(plain: string): string {
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", deriveKey(TENANT_SECRET_KEY_INFO), iv);
  const ct = Buffer.concat([c.update(plain, "utf8"), c.final()]);
  return `v1.${iv.toString("base64url")}.${c.getAuthTag().toString("base64url")}.${ct.toString("base64url")}`;
}

export function decryptValue(stored: string): string {
  const [v, iv, tag, ct] = stored.split(".");
  if (v !== "v1" || !iv || !tag || !ct) throw new Error("unrecognised tenant secret format");
  const d = createDecipheriv("aes-256-gcm", deriveKey(TENANT_SECRET_KEY_INFO), Buffer.from(iv, "base64url"));
  d.setAuthTag(Buffer.from(tag, "base64url"));
  return Buffer.concat([d.update(Buffer.from(ct, "base64url")), d.final()]).toString("utf8");
}

// ── Cache ────────────────────────────────────────────────────────────────────
// A Gemini call resolving its key through a database round trip every time
// would put a query in front of every AI reply and every embedding. Short TTL
// so that rotating a credential takes effect within a minute rather than
// needing a redeploy.
const TTL_MS = 60_000;
const cache = new Map<string, Stored & { at: number }>();

/** A saved row's value, or null if there is none — and whether a row exists that can't be unlocked. */
type Stored = { value: string | null; unreadable: boolean };

export function clearSecretCache(): void { cache.clear(); }

/**
 * The business a secret is read for or written to: the context tenant when
 * isolation is on, otherwise the recorded caller. currentTenantId() alone is
 * null for every request while MINDBIRD_TENANT_DB is off, which made another
 * business's request read the deployment's (the company's) LeadSquared and AI
 * keys, and its saves land on the company by the column default.
 */
function secretBusiness(): string | null {
  return currentTenantId() ?? callerTenantId();
}

const UNKNOWN_BUSINESS = "Could not tell which business this credential belongs to, so nothing was changed.";

// ── A saved key the server can't unlock (11 Dec) ─────────────────────────────
// Saved keys are locked with a key derived from the server's sign-in secret
// (keys.ts). If that secret changes, every row saved before it can no longer be
// opened. AnalytixLabs' Gemini key, saved 3 Nov, was one: the server quietly
// used its own backup key instead (refused by Google), and Settings still said
// "saved here". So an unreadable row is now its own state: never replaced by
// another key, shown as unreadable, and the error says to paste it again.

/** What a person sees when a saved key can't be read. Plain words; no names from the code. */
export function unreadableSecretMessage(key: string): string {
  const def = SECRET_BY_KEY.get(key);
  const name = (def?.label ?? "saved key").replace(/\s*\(optional\)\s*$/i, "");
  const where = def?.group === "leadsquared" ? "Integrations → LeadSquared" : "Settings → AI keys";
  return `Your saved ${name} can't be read any more, so it isn't being used. Paste it again in ${where} and press Save.`;
}

export class UnreadableSecretError extends Error {
  constructor(public readonly key: string) {
    super(unreadableSecretMessage(key));
    this.name = "UnreadableSecretError";
  }
}

/**
 * The value for `key` in the CURRENT tenant context, or "" if there is none.
 *
 * Returns "" rather than throwing: a missing credential means the integration
 * is not configured, which every caller already handles, whereas a throw would
 * turn an unconfigured integration into a failed webhook.
 */
export async function tenantSecret(key: string): Promise<string> {
  return (await readTenantSecret(key)).value;
}

/**
 * tenantSecret, plus whether this business has a saved key that can't be read.
 *
 * An unreadable key gives "" and `unreadable: true` — NEVER the deployment's
 * key in its place. The business chose its own key; quietly running on another
 * one (or on Mindbird AI credits) is a switch nobody agreed to. Callers that
 * can say so (genai.ts) raise UnreadableSecretError; the rest treat "" as
 * "not configured", which they already handle.
 */
export async function readTenantSecret(key: string): Promise<{ value: string; unreadable: boolean }> {
  const def = SECRET_BY_KEY.get(key);
  if (!def) throw new Error(`Unknown tenant secret "${key}"`);

  // With no business at all (platform work: a cron sweep, a script) there is
  // only the platform's own configuration — which is exactly right, because
  // that is the company's own deployment. A recorded caller is NOT "no
  // business": it is that business, whether or not isolation is on.
  const tenantId = secretBusiness();
  if (!tenantId) return { value: process.env[def.env] ?? "", unreadable: false };

  const hit = cache.get(`${tenantId}:${key}`);
  const stored = hit && Date.now() - hit.at < TTL_MS ? hit : await readStored(tenantId, key);

  if (stored.unreadable) return { value: "", unreadable: true };
  if (stored.value) return { value: stored.value, unreadable: false };

  // Nothing of their own. What happens now is the policy.
  if (def.fallback === "platform") return { value: process.env[def.env] ?? "", unreadable: false };
  return { value: tenantId === COMPANY_TENANT_ID ? process.env[def.env] ?? "" : "", unreadable: false };
}

async function readStored(tenantId: string, key: string): Promise<Stored> {
  let enc: string | undefined;
  try {
    // Filtered by business EXPLICITLY. RLS confines a tenant's confined
    // client, but the company runs on the unconfined service client and, with
    // isolation off, so does everybody — where a read by key alone matched
    // every business's row (maybeSingle then errors, or returns another
    // business's credential when only one exists).
    const { data } = await db().from("tenant_secrets").select("value_enc")
      .eq("tenant_id", tenantId).eq("key", key).maybeSingle();
    enc = (data as { value_enc?: string } | null)?.value_enc;
  } catch (e) {
    console.error(`[tenantsecrets] could not load ${key} for ${tenantId}: ${e instanceof Error ? e.message : String(e)}`);
  }
  const stored = enc ? unlock(enc, key, tenantId) : { value: null, unreadable: false };
  cache.set(`${tenantId}:${key}`, { ...stored, at: Date.now() });
  return stored;
}

/** Open a saved row. A row that won't open is "unreadable", never "none". */
function unlock(enc: string, key: string, tenantId: string): Stored {
  try {
    return { value: decryptValue(enc), unreadable: false };
  } catch (e) {
    // The sign-in secret changed after this was saved, or the row is corrupt.
    // The message only (never the row): it says nothing about the value.
    console.error(`[tenantsecrets] saved ${key} for ${tenantId} can't be read: ${e instanceof Error ? e.message : String(e)}`);
    return { value: null, unreadable: true };
  }
}

/** Which of a tenant's secrets are set, and what happens for the ones that are not. */
export interface SecretState extends SecretDef {
  set: boolean;
  /**
   * What this tenant actually uses right now.
   *   tenant   — saved in the portal for this business
   *   server   — the company's OWN key, set in the deployment's environment
   *              (a company-only fallback: no other business can reach it)
   *   platform — Mindbird's shared key, billed to the platform
   *   none     — not configured, so the integration is off
   *   unreadable — saved here, but the server can't unlock it, so it is not
   *              used and nothing replaces it: paste it again
   */
  source: "tenant" | "server" | "platform" | "none" | "unreadable";
  updatedAt: string | null;
  updatedBy: string | null;
}

export async function secretStates(tenantId: string): Promise<SecretState[]> {
  const rows = new Map<string, { updated_at: string; updated_by: string; unreadable: boolean }>();
  try {
    // This business's rows only — see readStored for why it is explicit.
    // value_enc is read only to check it still opens; no value leaves here.
    const { data } = await db().from("tenant_secrets").select("key,value_enc,updated_at,updated_by").eq("tenant_id", tenantId);
    for (const r of (data ?? []) as { key: string; value_enc: string; updated_at: string; updated_by: string }[]) {
      rows.set(r.key, { updated_at: r.updated_at, updated_by: r.updated_by, unreadable: unlock(r.value_enc, r.key, tenantId).unreadable });
    }
  } catch { /* table missing → everything reads as unset, which is honest */ }

  return SECRETS.map(def => {
    const row = rows.get(def.key);
    const set = !!row;
    if (row?.unreadable) {
      return { ...def, set, source: "unreadable" as const, updatedAt: row.updated_at ?? null, updatedBy: row.updated_by ?? null };
    }
    const platformHas = !!(process.env[def.env] ?? "").trim();
    const mayFallBack = def.fallback === "platform" || tenantId === COMPANY_TENANT_ID;
    // Gemini with no key of its own runs on Mindbird AI (0129), so it is not
    // "off": it is ours, inside the plan's AI credits — but only on the managed
    // key. The company's own key is never lent out (aibudget.managedGeminiKey).
    const managedAi = def.key === "GEMINI_API_KEY" && tenantId !== COMPANY_TENANT_ID
      && !!(process.env.MANAGED_GEMINI_API_KEY || "").trim();
    return {
      ...def,
      set,
      source: set ? "tenant"
        : managedAi ? "platform"
        : !(mayFallBack && platformHas) ? "none"
        // The company's own CRM keys live in the environment. Calling them
        // "Mindbird's, billed to the platform" told the company its own
        // LeadSquared was somebody else's and never said it was connected.
        : def.fallback === "company-only" ? "server" : "platform",
      updatedAt: row?.updated_at ?? null,
      updatedBy: row?.updated_by ?? null,
    };
  });
}

export async function setTenantSecret(key: string, value: string, actor: string): Promise<void> {
  if (!SECRET_BY_KEY.has(key)) throw new Error(`Unknown tenant secret "${key}"`);
  const trimmed = value.trim();
  if (!trimmed) return clearTenantSecret(key);
  return writeSecret(key, trimmed, actor);
}

async function writeSecret(key: string, trimmed: string, actor: string): Promise<void> {
  // The business is named on the row. Left to the column default it was
  // coalesce(current_tenant(), COMPANY) — so with isolation off another
  // business's key was saved AS THE COMPANY'S, replacing the company's own.
  const tenantId = secretBusiness();
  if (!tenantId) throw new Error(UNKNOWN_BUSINESS);

  const { error } = await db().from("tenant_secrets").upsert(
    { tenant_id: tenantId, key, value_enc: encryptValue(trimmed), updated_at: new Date().toISOString(), updated_by: actor },
    { onConflict: "tenant_id,key" },
  );
  if (error) throw new Error(error.message);
  clearSecretCache();
}

export async function clearTenantSecret(key: string): Promise<void> {
  return deleteSecret(key);
}

async function deleteSecret(key: string): Promise<void> {
  // By business AND key. By key alone, on the unconfined client, "remove my
  // LeadSquared key" removed every business's.
  const tenantId = secretBusiness();
  if (!tenantId) throw new Error(UNKNOWN_BUSINESS);
  const { error } = await db().from("tenant_secrets").delete().eq("tenant_id", tenantId).eq("key", key);
  if (error) throw new Error(error.message);
  clearSecretCache();
}

// ── Sign-in credentials ──────────────────────────────────────────────────────
// Logins a business gets by signing in (Meta Ads "Connect with Facebook"), not
// by typing a key into Settings. Same sealed table, same per-business rows, but:
//   • never listed in Settings, and the Settings route cannot write them
//     (it accepts SECRET_BY_KEY keys only);
//   • NO env fallback here at all — a business without its own gets "". The
//     owning module decides any fallback for the company (ads.ts keeps it
//     behind platformCredsAllowed()).
export const SIGN_IN_SECRETS = new Set(["meta_ads_login", "meta_ads_login_pending"]);

function signInKey(key: string): string {
  if (!SIGN_IN_SECRETS.has(key)) throw new Error(`Unknown sign-in credential "${key}"`);
  return key;
}

/** The business a credential is read for or written to, or null when unknown (callers fail closed). */
export function secretBusinessId(): string | null { return secretBusiness(); }

/**
 * This business's own value for a sign-in credential, or "" if it has none or
 * the business is unknown. `fresh` skips the one-minute cache — for a value
 * written moments ago, possibly by another server instance.
 */
export async function signInSecret(key: string, opts: { fresh?: boolean } = {}): Promise<string> {
  signInKey(key);
  const tenantId = secretBusiness();
  if (!tenantId) return "";
  const hit = opts.fresh ? undefined : cache.get(`${tenantId}:${key}`);
  const stored = hit && Date.now() - hit.at < TTL_MS ? hit : await readStored(tenantId, key);
  return stored.value ?? "";
}

export async function setSignInSecret(key: string, value: string, actor: string): Promise<void> {
  signInKey(key);
  const trimmed = value.trim();
  if (!trimmed) return deleteSecret(key);
  return writeSecret(key, trimmed, actor);
}

export async function clearSignInSecret(key: string): Promise<void> {
  signInKey(key);
  return deleteSecret(key);
}

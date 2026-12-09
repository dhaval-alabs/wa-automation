// Per-tenant credentials for the integration API.
//
// ── What was wrong ───────────────────────────────────────────────────────────
//
// Thirteen server-to-server routes authenticate against a single environment
// variable each. One key means one caller, and that caller is the company, so
// a second tenant could not call /api/broadcast at all — the only way to let
// them was to hand over the company's key, which reads and writes the
// company's own data. The credential WAS the identity.
//
// Here the identity comes from the key: a presented key finds its own row by
// hash, and that row names the tenant. Nothing is guessed from context.
//
// ── The order of the two checks, and why it is this way round ───────────────
//
// The platform's environment credential is checked FIRST, using the original
// helper for each route family rather than a reimplementation. Two reasons,
// and the second is the one that matters:
//
//   • it is the same code that ran before, so the company's live integrations
//     behave bit-for-bit as they did — this module is additive, not a rewrite
//     of a working auth path
//
//   • it means a database outage cannot break them. If the lookup came first
//     and Supabase were unreachable, every company broadcast would start
//     returning 401 for a reason that has nothing to do with the caller.
//     Tenant keys do need the database, and they fail closed when it is
//     unavailable — but a tenant losing API access during an outage is a very
//     different incident from the platform's own pipeline stopping.
//
// ── Storage ─────────────────────────────────────────────────────────────────
//
// Only sha256(key) is stored. A key is verified, never read back, so the
// plaintext exists exactly once — in the response that created it. See
// 0093_tenant_api_keys.sql for why a password KDF would be the wrong tool for
// a 256-bit random secret.

import { createHash, randomBytes } from "crypto";
import { db, serviceDb } from "./supabase";
import { currentTenantId, callerTenantId } from "./tenantstore";
import { queryTokenCandidates } from "./querytoken";

export type ApiScope =
  | "broadcast" | "contacts" | "events" | "crm" | "otp"
  // Added for the MCP's write half. A key minted before these existed does
  // not hold them, so the tools they cover stay invisible to it — which is
  // why the MCP filters on scopes rather than on a role.
  | "sequences" | "templates" | "flows" | "analytics" | "settings"
  // Campaign creatives (0130): send a round's template images.
  | "creatives"
  // Contact records (0134): keep full records from another system with each person.
  | "records";

export interface ScopeDef {
  key: ApiScope;
  label: string;
  /** Shown in the portal next to the checkbox. */
  detail: string;
}

// A registry rather than a bare union so the portal can render the choices and
// their consequences, instead of five words a customer has to guess at.
export const API_SCOPES: ScopeDef[] = [
  { key: "broadcast", label: "Broadcasts", detail: "Send template broadcasts to many contacts at once." },
  { key: "contacts", label: "Contacts", detail: "Read and create contacts." },
  { key: "events", label: "Events", detail: "Post lead and form events that trigger automations." },
  { key: "crm", label: "CRM bridge", detail: "Send and read individual chats, and embed the chat panel." },
  { key: "otp", label: "OTP", detail: "Send and verify one-time codes over WhatsApp." },
  { key: "sequences", label: "Journeys", detail: "Read and change drip journeys, and start or stop one lead's place in them." },
  { key: "templates", label: "Templates", detail: "Read, create and remove WhatsApp message templates." },
  { key: "flows", label: "Chatbot flows", detail: "Read the chatbot flows and the keywords that start them." },
  { key: "analytics", label: "Analytics", detail: "Read message, conversation and lead-source figures. No personal data." },
  { key: "settings", label: "Settings", detail: "Read and change account settings. Credentials are never readable — only replaceable." },
  { key: "creatives", label: "Campaign creatives", detail: "Send the images a campaign's template messages use, and read which image templates need one." },
  { key: "records", label: "Contact records", detail: "Store full records from your other systems (for example sign-ups) with each person, and confirm what was stored." },
];

const SCOPE_KEYS = new Set<string>(API_SCOPES.map(s => s.key));

/** The visible, non-secret part. `mb_live_` plus four characters. */
const PREFIX_LEN = 12;
const KEY_BYTES = 32;

export function hashKey(raw: string): string {
  return createHash("sha256").update(raw.trim(), "utf8").digest("hex");
}

export interface ApiKeyRecord {
  id: string;
  prefix: string;
  name: string;
  scopes: ApiScope[];
  createdAt: string;
  createdBy: string;
  lastUsedAt: string | null;
  revokedAt: string | null;
}

function mapKey(r: Record<string, unknown>): ApiKeyRecord {
  return {
    id: r.id as string,
    prefix: (r.prefix as string) ?? "",
    name: (r.name as string) ?? "",
    scopes: ((r.scopes as string[]) ?? []).filter((s): s is ApiScope => SCOPE_KEYS.has(s)),
    createdAt: r.created_at as string,
    createdBy: (r.created_by as string) ?? "",
    lastUsedAt: (r.last_used_at as string | null) ?? null,
    revokedAt: (r.revoked_at as string | null) ?? null,
  };
}

// ── Minting ─────────────────────────────────────────────────────────────────

/**
 * Everything that can be judged without touching the database.
 *
 * A key with no scopes authenticates successfully and is then refused by every
 * endpoint, which looks exactly like a broken key. Refusing to mint one is
 * cheaper than the support conversation.
 */
export function mintProblem(name: string, scopes: string[]): string | null {
  const n = (name ?? "").trim();
  if (!n) return "Give the key a name — you will need to tell it apart from the others later.";
  if (n.length > 80) return "That name is too long (80 characters max).";
  if (!Array.isArray(scopes) || scopes.length === 0) {
    return "Choose at least one thing this key may do.";
  }
  const unknown = scopes.filter(s => !SCOPE_KEYS.has(s));
  if (unknown.length) return `Not a known permission: ${unknown.join(", ")}`;
  return null;
}

export interface MintedKey {
  /** Shown once and never recoverable. */
  key: string;
  record: ApiKeyRecord;
}

/**
 * Create a key for the CURRENT tenant context.
 *
 * db(), not serviceDb(): under enforcement the insert lands on the caller's own
 * tenant because that is what the column default and the policy both say, so a
 * bug here cannot mint a key that belongs to another business.
 */
export async function mintApiKey(name: string, scopes: ApiScope[], by: string): Promise<MintedKey> {
  const problem = mintProblem(name, scopes);
  if (problem) throw new Error(problem);

  // Name the business explicitly.
  //
  // The column DEFAULTS to coalesce(current_tenant(), COMPANY) — 0093:87 —
  // and current_tenant() is NULL on a service-role connection, which is what
  // db() is whenever tenant enforcement is off. A key minted then was born
  // stamped as the COMPANY's, silently, and switching enforcement on later
  // does not repair the row. Refusing is the right failure: a key nobody can
  // trace to a business is worse than an error somebody has to read.
  const tenantId = keyBusiness();
  if (!tenantId) {
    throw new Error("Could not determine which business this key belongs to, so it was not created. This usually means tenant isolation is not enabled on this deployment (MINDBIRD_TENANT_DB).");
  }

  const raw = `mb_live_${randomBytes(KEY_BYTES).toString("base64url")}`;
  const { data, error } = await db()
    .from("tenant_api_keys")
    .insert({
      tenant_id: tenantId,
      key_hash: hashKey(raw),
      prefix: raw.slice(0, PREFIX_LEN),
      name: name.trim(),
      scopes,
      created_by: by || "",
    })
    .select()
    .single();

  if (error) throw new Error(`Could not create the key: ${error.message}`);
  if (!data) throw new Error("Could not create the key.");
  return { key: raw, record: mapKey(data as Record<string, unknown>) };
}

/**
 * Which business's keys a portal request may see and change: the context
 * tenant when isolation is on, the recorded caller otherwise. With isolation
 * off db() is the unconfined service client for everyone, so without an
 * explicit business filter one business listed — and could revoke — every
 * business's keys.
 */
function keyBusiness(): string | null {
  return currentTenantId() ?? callerTenantId();
}

/** Every key for the current tenant, newest first, revoked ones included. */
export async function listApiKeys(): Promise<ApiKeyRecord[]> {
  const tenantId = keyBusiness();
  if (!tenantId) throw new Error("Could not tell which business's keys to show.");
  const { data, error } = await db()
    .from("tenant_api_keys")
    .select("*")
    .eq("tenant_id", tenantId)
    .order("created_at", { ascending: false });
  if (error) throw new Error(`Could not read the keys: ${error.message}`);
  return ((data as Record<string, unknown>[]) ?? []).map(mapKey);
}

/**
 * Revoke a key. Returns false when it was already revoked or is not ours.
 *
 * A timestamp rather than a delete: "which keys were live on the 4th?" is the
 * question asked after an incident, and a deleted row cannot answer it.
 */
export async function revokeApiKey(id: string): Promise<boolean> {
  const tenantId = keyBusiness();
  if (!tenantId) throw new Error("Could not tell which business this key belongs to, so it was not revoked.");
  const { data, error } = await db()
    .from("tenant_api_keys")
    .update({ revoked_at: new Date().toISOString() })
    .eq("id", id)
    .eq("tenant_id", tenantId)
    .is("revoked_at", null)
    .select("id");
  if (error) throw new Error(`Could not revoke the key: ${error.message}`);
  return ((data as unknown[]) ?? []).length > 0;
}

// ── Resolution ──────────────────────────────────────────────────────────────

export interface Principal {
  tenantId: string;
  /** Which of the two credentials answered. */
  source: "tenant-key" | "platform-env";
  keyId?: string;
  prefix?: string;
  /**
   * Every scope this credential holds, not just the one that was checked.
   *
   * resolveApiKey answers "may this credential do X?", which is all the
   * thirteen REST routes need — each one knows its own scope up front. The
   * MCP endpoint does not: one route serves every tool, and which tools a
   * caller may even SEE is decided after the body is parsed. The row is
   * already selected with its scopes, so this returns what was read instead
   * of making the caller fetch the key a second time.
   */
  scopes: ApiScope[];
}

/**
 * Every credential shape the thirteen routes accept, in one place.
 *
 * The three route families read their credential from three different places —
 * a Bearer token, `x-crm-token` or `?token=`, and `x-otp-secret`. A tenant key
 * is accepted wherever that family already looks, so an integration switching
 * from the platform key to its own key changes the value and nothing else.
 *
 * Length-capped because these strings get hashed: an attacker should not be
 * able to make the server sha256 a megabyte by sending a large header.
 */
export function candidateCredentials(req: Request): string[] {
  const out: string[] = [];
  const push = (v: string | null | undefined) => {
    const s = (v ?? "").trim();
    if (s && s.length <= 200 && !out.includes(s)) out.push(s);
  };

  const auth = req.headers.get("authorization") ?? "";
  push(auth.replace(/^Bearer\s+/i, ""));
  push(req.headers.get("x-crm-token"));
  push(req.headers.get("x-otp-secret"));
  // Every form a query credential can arrive in, including the mangled one
  // LeadSquared sends. Shared with crm.ts, which checks the environment's
  // token — fixing only one of the two was the first attempt at this, and the
  // 401 did not move.
  for (const c of queryTokenCandidates(req.url)) push(c);

  return out;
}

// The platform's own credential for each route family — the ORIGINAL check,
// reached by dynamic import so this module can be used from any of them
// without an import cycle. Reusing the real helper is the point: the env path
// must not drift from what it was before per-tenant keys existed.
async function envAllows(req: Request, scope: ApiScope): Promise<boolean> {
  try {
    switch (scope) {
      case "crm": {
        const { crmAuthorized } = await import("./crm");
        return crmAuthorized(req);
      }
      case "otp": {
        const { otpAuthed } = await import("./otp");
        return otpAuthed(req);
      }
      default: {
        const { apiKeyOk } = await import("./apiauth");
        return apiKeyOk(req);
      }
    }
  } catch (e) {
    console.error("[apikeys] platform credential check failed", e);
    return false;
  }
}

const COMPANY = "00000000-0000-0000-0000-000000000001";

/**
 * Who is calling, and as which tenant?
 *
 * Returns null when nothing authenticates — the caller turns that into a 401.
 * Never throws: an unauthenticated request and a broken lookup must both end
 * as "no", not as a 500 that leaks which of the two it was.
 */
/**
 * Who is calling, without asking whether they may do a particular thing.
 *
 * resolveApiKey answers "may this credential do X?" and returns null when it
 * may not — right for the thirteen REST routes, because each knows its scope
 * before it reads the body. The MCP endpoint serves every tool from ONE
 * route and cannot know the scope until the call is parsed, so asking with a
 * hardcoded scope locked out every key that lacked it: a crm-only key was
 * refused 401 and the chat tools it exists to reach were unreachable.
 *
 * A key holding no scopes still RESOLVES here, and the caller shows it an
 * empty tool list. An unprivileged credential is not an invalid one, and 401
 * would say the wrong thing about it.
 *
 * Minted keys only. The platform's environment credential is deliberately
 * not consulted: it carries every scope and runs unconfined, which is the
 * cross-tenant credential the MCP design declined.
 */
export async function resolveAnyKey(req: Request): Promise<Principal | null> {
  return resolveMintedKey(req, null);
}

export async function resolveApiKey(req: Request, scope: ApiScope): Promise<Principal | null> {
  // 1. The platform's own key. Same code as before, and no database needed.
  if (await envAllows(req, scope)) {
    // The platform's own credential already bypasses per-key scoping — it is
    // gated on the environment, not on a row — so it holds every scope.
    return { tenantId: COMPANY, source: "platform-env", scopes: API_SCOPES.map(s => s.key) };
  }

  return resolveMintedKey(req, scope);
}

/** The minted-key half, with `null` meaning "any scope this key holds". */
// Every minted key starts with this (mintKey). A value that does not cannot
// match a row, so it is never looked up: every empty query key used to cost one
// service-role query before any rate limit, and a few KB of URL was hundreds of
// queries from an anonymous caller (audit WABA-013). Capped as well; the real
// shapes are a header or two and one query value.
const MINTED_PREFIX = "mb_live_";
const MAX_LOOKUPS = 4;

async function resolveMintedKey(req: Request, scope: ApiScope | null): Promise<Principal | null> {
  const candidates = candidateCredentials(req).filter(c => c.startsWith(MINTED_PREFIX)).slice(0, MAX_LOOKUPS);
  if (!candidates.length) return null;

  for (const raw of candidates) {
    let row: Record<string, unknown> | null = null;
    try {
      // serviceDb(), and this is the one place it is right: resolution runs
      // BEFORE any tenant context exists, so a tenant-confined client could
      // not see the row that decides which tenant to become. The lookup is an
      // exact match on a 256-bit hash, so it cannot enumerate anything — the
      // only row it can reach is the one whose key the caller already holds.
      const { data, error } = await serviceDb()
        .from("tenant_api_keys")
        .select("id, tenant_id, prefix, scopes, last_used_at")
        .eq("key_hash", hashKey(raw))
        .is("revoked_at", null)
        .maybeSingle();
      if (error) {
        console.error("[apikeys] lookup failed", error.message);
        return null;   // fail closed
      }
      row = (data as Record<string, unknown> | null) ?? null;
    } catch (e) {
      console.error("[apikeys] lookup threw", e);
      return null;     // fail closed
    }
    if (!row) continue;

    const scopes = ((row.scopes as string[]) ?? []).filter((v): v is ApiScope => SCOPE_KEYS.has(v));
    if (scope !== null && !scopes.includes(scope)) {
      // A real key being used somewhere it was not granted. Logged, because
      // this is either a misconfigured integration or someone probing with a
      // key they should not have — and both are worth being able to see.
      console.warn(`[apikeys] key ${row.prefix} lacks the "${scope}" permission`);
      continue;
    }

    touchKey(row.id as string, (row.last_used_at as string | null) ?? null);
    return {
      tenantId: (row.tenant_id as string) ?? COMPANY,
      source: "tenant-key",
      keyId: row.id as string,
      prefix: (row.prefix as string) ?? "",
      scopes,
    };
  }
  return null;
}

// One write per five minutes per key, fire-and-forget. "Last used" only needs
// to be good enough to answer "is this key still in use?" before revoking it,
// and a column updated on every request would put a write in front of every
// API call for a value nobody reads in real time.
const TOUCH_EVERY_MS = 300_000;

function touchKey(id: string, lastUsedAt: string | null): void {
  if (lastUsedAt) {
    const t = new Date(lastUsedAt).getTime();
    if (Number.isFinite(t) && Date.now() - t < TOUCH_EVERY_MS) return;
  }
  void serviceDb()
    .from("tenant_api_keys")
    .update({ last_used_at: new Date().toISOString() })
    .eq("id", id)
    .then(({ error }) => {
      if (error) console.error("[apikeys] touch failed", error.message);
    });
}

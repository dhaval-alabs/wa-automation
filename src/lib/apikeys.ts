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

export type ApiScope = "broadcast" | "contacts" | "events" | "crm" | "otp";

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

  const raw = `mb_live_${randomBytes(KEY_BYTES).toString("base64url")}`;
  const { data, error } = await db()
    .from("tenant_api_keys")
    .insert({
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

/** Every key for the current tenant, newest first, revoked ones included. */
export async function listApiKeys(): Promise<ApiKeyRecord[]> {
  const { data, error } = await db()
    .from("tenant_api_keys")
    .select("*")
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
  const { data, error } = await db()
    .from("tenant_api_keys")
    .update({ revoked_at: new Date().toISOString() })
    .eq("id", id)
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
  try {
    const u = new URL(req.url);
    push(u.searchParams.get("token"));

    // ── Clients that mangle the query string ───────────────────────────────
    //
    // LeadSquared's Custom Lead Action does not send "?token=<value>" as
    // written. It arrives as ONE parameter with an empty value and the whole
    // "token=<value>" inside the KEY — the "=" is encoded somewhere between
    // the connector's config box and the browser. The credential is present
    // and correct; it is simply not where searchParams can find it.
    //
    // Measured on the live connector, 12 Oct: a correctly configured button
    // answered 401 with the credential sitting in plain sight.
    //
    // Reading it anyway is a compatibility shim, not a loosening: the value
    // still has to MATCH, and it is the same value by the same route. The
    // alternative is telling an operator their correct configuration is
    // wrong, which is what we did for two hours.
    if (!u.searchParams.get("token")) {
      for (const [k, v] of u.searchParams.entries()) {
        if (v) continue;                       // a real name=value pair, not this case
        const m = /^token=(.+)$/i.exec(k);     // "token=<value>" swallowed into the key
        push(m ? m[1] : k);                    // …or a bare value pasted with no name
      }
    }
  } catch {
    // A request without a parseable URL still has its headers; no reason to
    // fail the whole resolution over the query string.
  }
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
export async function resolveApiKey(req: Request, scope: ApiScope): Promise<Principal | null> {
  // 1. The platform's own key. Same code as before, and no database needed.
  if (await envAllows(req, scope)) {
    return { tenantId: COMPANY, source: "platform-env" };
  }

  // 2. A minted tenant key.
  const candidates = candidateCredentials(req);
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

    const scopes = ((row.scopes as string[]) ?? []);
    if (!scopes.includes(scope)) {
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

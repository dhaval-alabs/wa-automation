// Tenant-confined database access.
//
// `db()` in supabase.ts connects as the SERVICE ROLE, which has BYPASSRLS. It
// can read and write every business's data and always could — that is why 477
// query call sites with no tenant filter are a leak waiting for a second
// tenant.
//
// This is the other door. `tenantDb(tenantId)` connects with a short-lived JWT
// carrying a tenant claim, so migration 0085's policies apply and Postgres
// itself refuses anything outside that tenant — on reads, updates, deletes AND
// inserts. A forgotten `.eq("tenant_id", …)` stops being a leak, because the
// filter is no longer the thing that enforces it.
//
// ── The failure mode to respect ──────────────────────────────────────────────
//
// RLS denies by returning NOTHING, not by raising. A request whose token is
// missing, expired or malformed sees an empty table rather than an error. So
// code on this client must never treat emptiness as proof that no data exists —
// "no conversations" and "no access" are indistinguishable here. Anything making
// a consequential decision from an empty result should use the service client
// and scope explicitly.

import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { SignJWT } from "jose";

const TOKEN_TTL_SECONDS = 300;
// Re-signing and re-creating a client per query would be wasteful; caching one
// forever would outlive its token. Cached per tenant and rebuilt a minute
// before expiry, so a long request cannot have its client expire mid-flight.
const REFRESH_MARGIN_MS = 60_000;

interface Cached { client: SupabaseClient; expiresAtMs: number }
const cache = new Map<string, Cached>();

function jwtSecret(): Uint8Array {
  const s = process.env.SUPABASE_JWT_SECRET?.trim();
  // Deliberately loud. The alternative — falling back to the service key — would
  // hand back a client that bypasses every policy while looking tenant-scoped,
  // which is the single worst outcome available here.
  if (!s) throw new Error("SUPABASE_JWT_SECRET is not configured — tenant-scoped database access is unavailable");
  if (s.length < 32) throw new Error("SUPABASE_JWT_SECRET is too short to sign HS256 (need ≥32 chars)");
  return new TextEncoder().encode(s);
}

export function tenantDbAvailable(): boolean {
  const s = process.env.SUPABASE_JWT_SECRET?.trim();
  return !!s && s.length >= 32;
}

/**
 * A PostgREST-compatible token confining a connection to one tenant.
 *
 * Exported because it, not the client wrapper, is the security-relevant unit:
 * the claims decide what Postgres will allow. Testing it directly also keeps
 * those tests off supabase-js internals, which are not API and move between
 * versions.
 *
 * `role` selects the Postgres role the query runs as, and it MUST be
 * `authenticated` — 0085's policies are granted to that role, and
 * `service_role` would bypass every one of them while the client still looked
 * tenant-scoped.
 */
export async function tenantToken(tenantId: string, expSeconds = TOKEN_TTL_SECONDS): Promise<string> {
  if (!tenantId) throw new Error("tenantToken requires a tenant id");
  const now = Math.floor(Date.now() / 1000);
  return new SignJWT({ role: "authenticated", tenant_id: tenantId })
    .setProtectedHeader({ alg: "HS256" })
    .setIssuedAt(now)
    .setExpirationTime(now + expSeconds)
    .sign(jwtSecret());
}

/**
 * A client confined by the database to one tenant.
 *
 * Every query through it is subject to migration 0085's policies. Inserts need
 * no tenant_id in the payload — the column default reads the same claim — so
 * existing calling code is attributed correctly without being changed.
 */
export async function tenantDb(tenantId: string): Promise<SupabaseClient> {
  if (!tenantId) throw new Error("tenantDb requires a tenant id");
  const hit = cache.get(tenantId);
  if (hit && hit.expiresAtMs - REFRESH_MARGIN_MS > Date.now()) return hit.client;

  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  if (!url) throw new Error("NEXT_PUBLIC_SUPABASE_URL is not configured");
  const token = await tenantToken(tenantId, TOKEN_TTL_SECONDS);

  // ── apikey and Authorization are NOT interchangeable on Supabase ──────────
  //
  // This used to send the signed token as BOTH, on the belief that "PostgREST
  // accepts it in either position". PostgREST does. Supabase's gateway sits in
  // front of PostgREST and does not: it validates `apikey` against the
  // project's own publishable/anon and secret keys and rejects anything else
  // with 401 {"message":"Invalid API key"} before the request reaches
  // PostgREST at all. So tenantDb() could never have worked, with any secret.
  //
  // THAT is what emptied the portal on 18 Sep, not a mismatched
  // SUPABASE_JWT_SECRET. A 401 comes back through supabase-js as
  // { data: null, error }, and this codebase reads `const { data } = …`
  // followed by `data ?? []` in hundreds of places — so a rejected request is
  // indistinguishable from an empty table. Measured against the live project:
  // token-as-apikey → 401; project key as apikey + this token as Bearer → 200.
  //
  // RLS still applies, which was the thing worth checking before trusting this
  // shape. Also measured: a token claiming a tenant that does not exist sees
  // ZERO rows while the company's token sees all of its own. The Authorization
  // JWT decides the role and the policies; `apikey` only gets past the gate.
  //
  // Prefer a publishable/anon key when one is configured — it is the key meant
  // for this position and carries no privileges of its own. The service key is
  // the fallback because it is the one this deployment actually has, and it is
  // safe HERE precisely because the measurement above shows Authorization wins.
  const gatewayKey =
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY?.trim() ||
    process.env.SUPABASE_PUBLISHABLE_KEY?.trim() ||
    process.env.SUPABASE_SERVICE_KEY?.trim();
  if (!gatewayKey) {
    throw new Error(
      "No Supabase API key for the gateway — set NEXT_PUBLIC_SUPABASE_ANON_KEY (preferred) or SUPABASE_SERVICE_KEY",
    );
  }

  const client = createClient(url, gatewayKey, {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { headers: { apikey: gatewayKey, Authorization: `Bearer ${token}` } },
  });

  cache.set(tenantId, { client, expiresAtMs: Date.now() + TOKEN_TTL_SECONDS * 1000 });
  return client;
}

// Visible for tests, and for a deploy that needs to drop every cached client
// after the secret is rotated.
export function clearTenantDbCache(): void {
  cache.clear();
}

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

  // The signed token is used as BOTH apikey and Authorization. PostgREST accepts
  // it in either position; sending it as the apikey too means no separate anon
  // key is needed, which is one fewer secret to keep in step.
  const client = createClient(url, token, {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { headers: { Authorization: `Bearer ${token}` } },
  });

  cache.set(tenantId, { client, expiresAtMs: Date.now() + TOKEN_TTL_SECONDS * 1000 });
  return client;
}

// Visible for tests, and for a deploy that needs to drop every cached client
// after the secret is rotated.
export function clearTenantDbCache(): void {
  cache.clear();
}

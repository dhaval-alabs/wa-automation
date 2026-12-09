import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { scopeToBusiness, scopeTenant } from "./scopedclient";

let cached: SupabaseClient | null = null;

// ── Why the tenant context is REGISTERED here rather than imported ───────────
//
// tenantcontext.ts uses node:async_hooks, which cannot be bundled for the
// browser. This module is reached transitively from client components (via
// teams.ts, among others), so importing it directly broke `next build`
// outright with "Reading from node:async_hooks is not handled".
//
// Chasing each import chain would have worked until the next one appeared. So
// the dependency points the other way: tenantcontext registers a resolver when
// it is loaded, which only ever happens on the server. When it has not been
// loaded — every client bundle, and any server path that never opens a context
// — the resolver is null and db() is the service client, exactly as before.
type Resolver = () => SupabaseClient | null;
let resolveTenantClient: Resolver | null = null;

export function setTenantClientResolver(fn: Resolver): void {
  resolveTenantClient = fn;
}

/**
 * The service-role client. Bypasses RLS and can read and write EVERY tenant.
 *
 * Use this only where cross-tenant access is the point — a cron sweep, the owner
 * board — or for the platform tables that have no tenant_id at all
 * (wa_webhook_dedup, wa_login_attempts, and the three credential tables). Those
 * have RLS enabled with no policy, so a tenant-confined client sees NOTHING in
 * them: webhook dedup would find no prior message and process every inbound
 * twice.
 *
 * Never import into client code.
 */
export function serviceDb(): SupabaseClient {
  if (cached) return cached;
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_KEY;
  if (!url || !key) throw new Error("Supabase env not configured (NEXT_PUBLIC_SUPABASE_URL / SUPABASE_SERVICE_KEY)");
  cached = createClient(url, key, { auth: { persistSession: false } });
  return cached;
}

/**
 * The database, scoped to whoever the current work belongs to.
 *
 * Inside runAsTenant() this is a client the database confines to that tenant, so
 * a query with no `.eq("tenant_id", …)` is still safe. Outside one it is the
 * service client, exactly as it has always been — which is why adding this
 * changes nothing until entry points start opening a context.
 */
export function db(): SupabaseClient {
  const client = resolveTenantClient?.() ?? serviceDb();
  // Inside any business's work — the company's included, and with the
  // isolation switch off — every query on a business-owned table is confined
  // to that business (scopedclient.ts). Cross-business work uses serviceDb()
  // or runUnscoped(), by name.
  const tenantId = scopeTenant();
  return tenantId ? scopeToBusiness(client, tenantId) : client;
}

// File storage moved to mediastore.ts (server only): files are stored once per
// business, named by their content. It cannot live here, because this module is
// reached from client bundles and the store needs the tenant context.

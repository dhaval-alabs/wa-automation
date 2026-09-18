// The tenant context store, and nothing else.
//
// Split out of tenantcontext.ts so that a module needing only "which tenant is
// this?" does not drag in the whole wiring. tenantcontext imports tenantdb and
// supabase and registers the resolver as a side effect of being imported —
// which is deliberate there, but means anything importing it inherits that
// graph. tenantsecrets.ts wants one string; it should not pull in the Supabase
// client to get it.
//
// This module imports node:async_hooks and a type. That is the whole point:
// it is the primitive, and the policy lives next door.
import { AsyncLocalStorage } from "node:async_hooks";
import type { SupabaseClient } from "@supabase/supabase-js";

export interface TenantCtx { tenantId: string; client: SupabaseClient }

export const tenantStore = new AsyncLocalStorage<TenantCtx>();

/** The confined client for the current context, or null outside one. */
export function currentTenantClient(): SupabaseClient | null {
  return tenantStore.getStore()?.client ?? null;
}

/**
 * Which tenant the current work belongs to, or null outside a context.
 *
 * Useful for attributing a write explicitly rather than relying on the column
 * default, and for resolving per-tenant configuration.
 */
export function currentTenantId(): string | null {
  return tenantStore.getStore()?.tenantId ?? null;
}

/**
 * Run `fn` with NO tenant context, so db() returns the service client.
 *
 * For work that is legitimately cross-tenant from inside a tenant-scoped call —
 * a cron sweep, the owner board. Named rather than achieved by accident, so
 * that reading it makes the intent obvious and a reviewer can ask why.
 */
export function runUnscoped<T>(fn: () => T): T {
  return tenantStore.exit(fn);
}

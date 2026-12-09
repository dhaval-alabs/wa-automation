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
 * Who is ASKING, separate from which client db() uses.
 *
 * tenantStore only exists while isolation is switched on (MINDBIRD_TENANT_DB),
 * so with it off a trial tenant's request looks exactly like the company's: no
 * tenant at all. That was fine for reading rows — db() is the same client
 * either way — but not for deciding whose Meta account a call may use. With no
 * tenant visible, any signed-in member of any workspace fell through to the
 * company's env token and could list, rename and delete the company's forms,
 * templates and ad campaigns.
 *
 * scoped() records the session's tenant here whatever the switch says. It
 * changes nothing about the database; it only answers "who is this request
 * for?" — see platformcreds.ts.
 */
export const callerStore = new AsyncLocalStorage<string>();

/** The signed-in caller's tenant, whether or not isolation is switched on; null outside a request. */
export function callerTenantId(): string | null {
  return tenantStore.getStore()?.tenantId ?? callerStore.getStore() ?? null;
}

/**
 * Run `fn` with NO tenant context, so db() returns the service client.
 *
 * For work that is legitimately cross-tenant from inside a tenant-scoped call —
 * a cron sweep, the owner board. Named rather than achieved by accident, so
 * that reading it makes the intent obvious and a reviewer can ask why.
 */
export function runUnscoped<T>(fn: () => T): T {
  // Remembers which caller it stepped out of, so db() stops confining queries
  // to that caller — and starts again for any business opened inside.
  return unscopedFor.run(callerStore.getStore() ?? null, () => tenantStore.exit(fn));
}

/** The caller a runUnscoped() block stepped out of; undefined outside one. */
const unscopedFor = new AsyncLocalStorage<string | null>();

/**
 * The business db() confines queries to (scopedclient.ts), or null.
 *
 * The context's business when one is open (isolation on, the company
 * included); else the signed-in caller's (isolation off — scoped() records it
 * for every portal request); else nobody. Inside runUnscoped() it is nobody,
 * until a business is opened again inside it.
 */
export function scopeTenantId(): string | null {
  const ctx = tenantStore.getStore();
  if (ctx) return ctx.tenantId;
  const caller = callerStore.getStore() ?? null;
  const exitedFrom = unscopedFor.getStore();
  if (exitedFrom !== undefined && exitedFrom === caller) return null;
  return caller;
}

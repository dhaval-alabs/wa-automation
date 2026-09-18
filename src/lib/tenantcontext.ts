// Which tenant the current unit of work belongs to, without passing it through
// every function that might need it.
//
// The WhatsApp webhook resolves its channel — and therefore its tenant — in the
// first few lines. Getting that value to the ~45 write sites it reaches, across
// 19 modules, would otherwise mean a parameter on every function between here
// and there, plus every one of THEIR callers, most of which have nothing to do
// with tenancy.
//
// So it is carried out of band. runAsTenant() signs a tenant-claimed token once,
// builds the RLS-confined client, and puts it in an AsyncLocalStorage store for
// the duration of the callback. db() consults that store, so existing call sites
// become tenant-scoped without being edited.
//
// Verified that the store survives every async shape this codebase uses: awaited
// promises, Promise.all, nested async functions, the fire-and-forget
// `void (async () => …)()` used for audit logging, and a promise created inside
// the scope but awaited outside it.
//
// ── The failure mode, and why stage 3 matters ────────────────────────────────
//
// If the context is ever lost, db() falls back to the SERVICE client, which
// bypasses RLS. Reads would then return other tenants' rows and writes would be
// attributed by the column default — silently, because nothing can detect that a
// context which should exist does not.
//
// Stage 3 is what converts that into a loud failure: with the company fallback
// removed from the tenant_id default and the column NOT NULL, a write outside a
// context inserts NULL and the database refuses it. Until stage 3 lands, treat
// the fallback as the known weak point of this mechanism rather than as a
// safety net.

import { AsyncLocalStorage } from "node:async_hooks";
import type { SupabaseClient } from "@supabase/supabase-js";
import { tenantDb, tenantDbAvailable } from "./tenantdb";
import { setTenantClientResolver } from "./supabase";

interface Ctx { tenantId: string; client: SupabaseClient }

const als = new AsyncLocalStorage<Ctx>();

/**
 * Run `fn` with every db() call inside it confined to `tenantId` by Postgres.
 *
 * The token is signed and the client built ONCE, before the callback starts,
 * because db() is synchronous and cannot await anything.
 */
export async function runAsTenant<T>(tenantId: string, fn: () => Promise<T>): Promise<T> {
  if (!tenantId) throw new Error("runAsTenant requires a tenant id");
  const client = await tenantDb(tenantId);
  // als.run(), not als.enterWith(). run() binds the store to this callback and
  // restores whatever was there when it returns or throws; enterWith() mutates
  // the current execution context and never unsets.
  //
  // Honest note: a mutation test swapping run() for enterWith() passed every
  // test in tenantcontext.test.ts. It survives because enterWith would be called
  // in this function's own continuation — a CHILD of the caller's context — so
  // it cannot leak upward, and the scope tests cannot observe the difference.
  // run() is kept because it is the API that guarantees restoration rather than
  // happening not to break, but that is a judgement here, not a tested property.
  return als.run({ tenantId, client }, fn);
}

// The confined client for the current context, or null outside one.
export function currentTenantClient(): SupabaseClient | null {
  return als.getStore()?.client ?? null;
}

// Which tenant the current work belongs to, or null outside a context. Useful
// for attributing a write explicitly rather than relying on the column default.
export function currentTenantId(): string | null {
  return als.getStore()?.tenantId ?? null;
}

/**
 * Run `fn` with NO tenant context, so db() returns the service client.
 *
 * For work that is legitimately cross-tenant from inside a tenant-scoped call —
 * a cron sweep, the owner board. Named rather than achieved by accident, so that
 * reading it makes the intent obvious and a reviewer can ask why.
 */
export function runUnscoped<T>(fn: () => T): T {
  return als.exit(fn);
}

/**
 * Is database-enforced tenant isolation switched on?
 *
 * Requires BOTH the signing secret and an explicit MINDBIRD_TENANT_DB=on.
 *
 * The flag exists so that adding the secret does not, by itself, change how
 * requests behave. Without it, pasting SUPABASE_JWT_SECRET into Vercel would
 * silently move every webhook onto a confined client on the next request, with
 * no deploy and nothing in the commit history to point at — and if anything were
 * wrong, the symptom would be dropped inbound messages. Two deliberate steps,
 * in whichever order, and neither alone does anything.
 */
export function enforcementEnabled(): boolean {
  return tenantDbAvailable() && (process.env.MINDBIRD_TENANT_DB ?? "").trim().toLowerCase() === "on";
}

/**
 * Run `fn` confined to `tenantId` when enforcement is on, and exactly as before
 * when it is not.
 *
 * The fallback is what makes wiring an entry point safe to deploy ahead of the
 * secret: with the switch off this is a plain function call, so a bug in the
 * enforcement path cannot drop a customer's message until somebody turns it on.
 */
export async function withTenantIfEnabled<T>(tenantId: string | null | undefined, fn: () => Promise<T>): Promise<T> {
  if (!tenantId || !enforcementEnabled()) return fn();
  return runAsTenant(tenantId, fn);
}

// Registered on import, so db() can consult the context without supabase.ts
// importing node:async_hooks — which cannot be bundled for the browser and
// broke the production build when the dependency ran the other way. Importing
// this module anywhere on the server is what switches the behaviour on.
setTenantClientResolver(currentTenantClient);

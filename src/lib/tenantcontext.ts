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

import { tenantDb, tenantDbAvailable } from "./tenantdb";
import { setTenantClientResolver, serviceDb } from "./supabase";
import { setScopeTenantResolver } from "./scopedclient";
import { COMPANY_TENANT_ID } from "./tenant";
import { verifyTenantDb } from "./tenantpreflight";
import { tenantStore as als, callerStore, callerTenantId, currentTenantClient, currentTenantId, runUnscoped, scopeTenantId } from "./tenantstore";
import { setTenantIdResolver } from "./tenantfilter";
import { setAiBusinessResolver } from "./ai-tenant";
import { primeBusinessLocale } from "./businesstz";

// Re-exported so the many existing importers of this module keep working. The
// store itself lives in tenantstore.ts, which imports nothing but async_hooks —
// see there for why.
export { currentTenantClient, currentTenantId, runUnscoped };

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

// ── Fail closed while there is no separation ──────────────────────────────────
//
// With MINDBIRD_TENANT_DB off nothing in the database tells one business's rows
// from another's: db() is the unconfined service client for every request, and
// every insert that does not name its business is stamped as the company's by
// the column default. Module-by-module fixes (callerTenantId) close the paths
// that have been found; they cannot prove there is no path left.
//
// So with the switch off, a business other than the company does not get to
// operate at all: it cannot sign in, its API keys are refused, and self-serve
// signup is closed. The company is never affected — it is the deployment.
//
// ONE check, named for what it decides, so every entry point that needs it
// calls the same function and a grep lists them all:
//   - src/app/api/admin/login/route.ts       (password sign-in)
//   - src/lib/routescope.ts keyScoped()      (per-business API keys)
//   - src/app/api/signup/route.ts, start/     (self-serve signup)
//   - passkey sign-in: auth.ts / login/passkey/verify must call
//     businessUnavailableReason(user.tenantId) before createSession.

/** What a refused business is told. Says what is wrong without blaming them. */
export const BUSINESS_UNAVAILABLE_MESSAGE =
  "This workspace isn't available yet — separation between businesses is switched off on this deployment.";

/**
 * May a business other than the company operate on this deployment?
 *
 * True only when database-enforced isolation is on. Everything else in this
 * file explains why that is the precondition.
 */
export function otherBusinessesAllowed(): boolean {
  return enforcementEnabled();
}

/**
 * Why `tenantId` may not operate here, or null when it may.
 *
 * The company (and "no business" — platform work) is never refused. Any other
 * business is refused while otherBusinessesAllowed() is false.
 */
export function businessUnavailableReason(tenantId: string | null | undefined): string | null {
  if (!tenantId || tenantId === COMPANY_TENANT_ID) return null;
  return otherBusinessesAllowed() ? null : BUSINESS_UNAVAILABLE_MESSAGE;
}

/**
 * Run `fn` as the COMPANY, on the service client rather than a confined one.
 *
 * ── Why this exists ──────────────────────────────────────────────────────────
 *
 * On 2026-09-18 enforcement was switched on in production with a
 * SUPABASE_JWT_SECRET that did not match the Supabase project. PostgREST could
 * not verify the token, so current_tenant() was NULL, so every policy's
 * `tenant_id = current_tenant()` was NULL, so every table read back EMPTY.
 *
 * The internal portal went blank. 2,509 conversations, 22,819 messages and
 * 2,249 contacts were all still in the database, on the correct tenant, and
 * none of them were visible. Nothing errored, because RLS denies by returning
 * nothing rather than by raising — the Settings page showed "1 person with
 * portal access" purely because that count falls back to the ADMIN_USER env
 * var when the database returns no rows.
 *
 * AnalytixLabs runs its business on this portal every day. It must not be
 * reachable from a tenancy switch at all, so the company no longer goes through
 * the confined client: it gets a context carrying its tenant id (so
 * currentTenantId(), per-tenant secrets and attribution keep working) whose
 * client is the plain service client.
 *
 * ── What this gives up, stated plainly ───────────────────────────────────────
 *
 * The guarantee customers need SURVIVES INTACT: a Mindbird tenant still runs on
 * a confined client and still cannot see anybody else's rows, company included.
 * Isolation is not weakened in the direction that protects customers.
 *
 * What is given up is the other direction. Company requests are not walled off
 * from tenants' rows, so a company-facing query that forgets its own filter
 * could surface a customer's data to an AnalytixLabs admin. That is accepted
 * deliberately: AnalytixLabs operates the platform and the owner console reads
 * across tenants by design anyway. It is a real trade and it is chosen, not
 * overlooked.
 *
 * ── What this does NOT fix ───────────────────────────────────────────────────
 *
 * A wrong secret would still empty a REAL TENANT's view, just as silently. The
 * internal portal is now out of that blast radius; a customer is not. A
 * preflight that proves a signed token can actually read a row before
 * enforcement engages is the fix for that, and is not in this change.
 */
export function runAsCompany<T>(fn: () => Promise<T>): Promise<T> {
  return als.run({ tenantId: COMPANY_TENANT_ID, client: serviceDb() }, fn);
}

/**
 * Run `fn` confined to `tenantId` when enforcement is on, and exactly as before
 * when it is not.
 *
 * The fallback is what makes wiring an entry point safe to deploy ahead of the
 * secret: with the switch off this is a plain function call, so a bug in the
 * enforcement path cannot drop a customer's message until somebody turns it on.
 */
export async function withTenantIfEnabled<T>(tenantId: string | null | undefined, work: () => Promise<T>): Promise<T> {
  if (!tenantId) return work();
  // The business's own time zone for everything inside (businesstz.ts). Read
  // inside the context, so it is this business's setting; never throws.
  const fn = async () => { await primeBusinessLocale(); return work(); };
  if (!enforcementEnabled()) {
    // The database is untouched with the switch off, but WHO the work is for
    // is still recorded for another business, exactly as scoped() does for a
    // portal request. Without it a webhook, widget or API-key request for
    // business B looked like company work to platformcreds.ts (so a send with
    // no usable number of B's own left from the company's env number), to
    // booking.ts (B's chats booked into the company's calendar) and to
    // outbound events. The company itself is left exactly as before.
    // The company too (9 Dec 2026): with nobody recorded, db() could not
    // confine the company's API-key requests and webhooks, so they read every
    // business's rows. platformcreds treats the company and "nobody" alike, so
    // recording it changes nothing else.
    return callerStore.run(tenantId, fn);
  }
  // The company runs unconfined — see runAsCompany for why.
  if (tenantId === COMPANY_TENANT_ID) return runAsCompany(fn);

  // Everything below is a REAL tenant, and from here the only acceptable
  // outcomes are "correctly confined" or "loudly broken".
  //
  // If the token does not reach Postgres, running anyway would put this tenant
  // on a client that can see nothing — and they would experience that as an
  // empty account with no error, which is precisely how 18 Sep went unnoticed.
  // Refusing is worse for one request and enormously better for everyone,
  // because somebody finds out in minutes rather than never.
  //
  // It fails CLOSED and not open: the tempting alternative, dropping back to
  // the service client so the request still works, would hand this tenant every
  // other tenant's rows. An outage is recoverable; that is not.
  //
  // The verdict is cached (5 min healthy, 30s broken), so this costs a map
  // lookup on the hot path and notices a corrected secret within half a minute.
  const verdict = await verifyTenantDb();
  if (!verdict.ok) {
    throw new Error(
      `Tenant isolation is not working, refusing to serve tenant ${tenantId}: ${verdict.reason}. ${verdict.fix}`,
    );
  }
  return runAsTenant(tenantId, fn);
}

// Registered on import, so db() can consult the context without supabase.ts
// importing node:async_hooks — which cannot be bundled for the browser and
// broke the production build when the dependency ran the other way. Importing
// this module anywhere on the server is what switches the behaviour on.
setTenantClientResolver(currentTenantClient);
// And which business db() confines every query to (scopedclient.ts).
setScopeTenantResolver(scopeTenantId);
// Same reason, for the explicit tenant filter on phone/key lookups (tenantfilter.ts).
setTenantIdResolver(scopeTenantId);   // the business doing the work, with the switch on or off (9 Dec 2026)
// And for ai-tenant.ts aiTenantId(): the context tenant, else the recorded
// caller — so another business's AI work is never taken for the company's
// with enforcement off. ai-tenant.ts is reachable from client bundles (via
// store.ts) and so cannot import tenantstore itself.
setAiBusinessResolver(() => currentTenantId() ?? callerTenantId());

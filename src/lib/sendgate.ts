// Does this tenant's subscription still permit sending?
//
// ── Why this exists ──────────────────────────────────────────────────────────
//
// tenantMaySend() has been correct since the day it was written, and until now
// it was called from exactly ONE place: cronpasses.ts, which divides the cron
// budget between tenants. So suspending a tenant stopped their scheduled work
// and nothing else. They could still open the portal and broadcast, reply, send
// templates and mint OTPs — every interactive path — because broadcast.ts,
// campaign.ts and whatsapp.ts had no status check at all.
//
// "Suspended" that does not suspend anything is not a billing control; it is a
// label. Without this there is no mechanism by which non-payment costs anyone
// anything, which makes charging for the product impossible to enforce.
//
// ── Why it fails OPEN ────────────────────────────────────────────────────────
//
// Unusually for a gate in this codebase, a lookup failure here ALLOWS the send.
// That is deliberate and it is about which mistake is worse:
//
//   fail closed on a database blip → every paying tenant's messages stop. A
//     product outage, visible to their customers, caused by our infrastructure.
//   fail open on a database blip → a suspended tenant sends for up to a minute
//     longer than they should. A billing leak measured in pennies.
//
// The tenant-isolation gate in tenantcontext.ts fails CLOSED for the opposite
// reason: there the downside is one business reading another's data. Same
// codebase, opposite defaults, because the asymmetries point opposite ways.
//
// ── What it does NOT cover, stated plainly ───────────────────────────────────
//
// The business is the context tenant when isolation is on, and otherwise the
// recorded caller (tenantstore callerStore). It used to be the context tenant
// only, which made this inert while MINDBIRD_TENANT_DB was off: a suspended or
// cancelled business's portal, API and webhook sends all went out, because
// currentTenantId() is null for every request in that mode. Work with no
// business at all (platform work) is still allowed, exactly as before, and the
// company — which operates the platform — is never stopped by this gate.

import { currentTenantId, callerTenantId } from "./tenantstore";
import { COMPANY_TENANT_ID, listTenants, tenantMaySend, type Tenant } from "./tenant";

// Short enough that suspending a tenant in the owner console takes effect while
// somebody is still watching, long enough that a broadcast of 5,000 recipients
// does not re-read the register 5,000 times.
const TTL_MS = 60_000;

interface Entry { status: Tenant["status"] | null; atMs: number }
const cache = new Map<string, Entry>();

/** Visible for tests, and for the owner console after it changes a status. */
export function clearSendGateCache(): void {
  cache.clear();
}

async function statusOf(tenantId: string): Promise<Tenant["status"] | null> {
  const hit = cache.get(tenantId);
  if (hit && Date.now() - hit.atMs < TTL_MS) return hit.status;
  try {
    // listTenants() reads through serviceDb() explicitly — which matters here,
    // because `tenants` has RLS enabled with NO policy (0089). Called on the
    // confined client from inside a tenant context it would return zero rows,
    // and this gate would then conclude "unknown tenant" for every real tenant
    // on the platform.
    const all = await listTenants();
    for (const t of all) cache.set(t.id, { status: t.status, atMs: Date.now() });
    const found = all.find(t => t.id === tenantId);
    const status = found?.status ?? null;
    cache.set(tenantId, { status, atMs: Date.now() });
    return status;
  } catch (e) {
    console.error("[sendgate] could not read the tenant register:", e instanceof Error ? e.message : e);
    return null;   // fails open — see the header
  }
}

/**
 * The reason this send must not go out, or null when it may.
 *
 * Returns a string a person can act on, because every caller surfaces it as the
 * send's own error and that string is what an admin reads in the portal.
 */
export async function sendBlockedReason(): Promise<string | null> {
  return businessBlockedReason(currentTenantId() ?? callerTenantId());
}

/**
 * The same verdict for a business named explicitly — for entry points that know
 * the business before any context exists (an API key: routescope keyScoped).
 *
 * Suspended and cancelled are refused; a business deleted through
 * tenantdelete.requestDeletion is cancelled by that same update, so it is
 * covered here too. Null for no business, the company, an unknown business,
 * and an unreadable register (fails open — see the header).
 */
export async function businessBlockedReason(tenantId: string | null | undefined): Promise<string | null> {
  if (!tenantId) return null;   // no business — platform work, behaves exactly as before
  if (tenantId === COMPANY_TENANT_ID) return null;   // the company operates the platform

  const status = await statusOf(tenantId);
  if (status === null) return null;   // unknown or unreadable — fail open

  if (tenantMaySend(status)) return null;

  // 'grace' and 'trialing' are permitted by tenantMaySend, so anything landing
  // here is suspended or cancelled.
  return status === "cancelled"
    ? "This account is cancelled, so messages cannot be sent. Contact support to reactivate it."
    : "This account is suspended, so messages cannot be sent. Settle the outstanding invoice to resume sending.";
}

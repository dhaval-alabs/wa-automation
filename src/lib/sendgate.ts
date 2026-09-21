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
// The tenant is read from the async context, so this is inert while
// MINDBIRD_TENANT_DB is off — currentTenantId() is null and everything is
// allowed, exactly as today. That is acceptable only because enforcement being
// on is already the precondition for having a second tenant at all: with it off
// two tenants would be reading each other's rows, which is a larger problem
// than an unenforced suspension. It is not a reason to relax about it.

import { currentTenantId } from "./tenantstore";
import { listTenants, tenantMaySend, type Tenant } from "./tenant";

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
  const tenantId = currentTenantId();
  if (!tenantId) return null;   // no context — behaves exactly as before

  const status = await statusOf(tenantId);
  if (status === null) return null;   // unknown or unreadable — fail open

  if (tenantMaySend(status)) return null;

  // 'grace' and 'trialing' are permitted by tenantMaySend, so anything landing
  // here is suspended or cancelled.
  return status === "cancelled"
    ? "This account is cancelled, so messages cannot be sent. Contact support to reactivate it."
    : "This account is suspended, so messages cannot be sent. Settle the outstanding invoice to resume sending.";
}

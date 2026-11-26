// An explicit tenant filter for queries that find rows by something other
// than their id — a phone number, a settings key, an event name.
//
// Inside a REAL tenant's context db() is a confined client, so a forgotten
// `.eq("tenant_id", …)` is harmless there. The company is different: it runs on
// the unconfined service client (tenantcontext.ts runAsCompany), so a bare
// `.eq("phone", p)` in a company webhook matched — and then UPDATED, merged or
// deleted — another business's conversation or contact with the same phone
// number. ownRows() adds the filter whenever a context names the tenant.
//
// Outside any context it changes nothing. That is deliberate: with enforcement
// switched off there is no context at all and every row is attributed to the
// company by the column default, so a filter there would only hide rows.
//
// It imports nothing. supabase.ts is reached from client bundles and
// tenantstore.ts needs node:async_hooks, so — like the confined-client resolver
// in supabase.ts — tenantcontext.ts registers the lookup when it loads (server
// only). Not loaded means no context can exist, so "no filter" is exact.

type IdResolver = () => string | null;
let resolveTenantId: IdResolver | null = null;

export function setTenantIdResolver(fn: IdResolver): void {
  resolveTenantId = fn;
}

/** The tenant the current context names, or null outside one. */
export function contextTenantId(): string | null {
  try { return resolveTenantId?.() ?? null; } catch { return null; }
}

/** `q.eq("tenant_id", <context tenant>)` when a context names one; `q` unchanged otherwise. */
export function ownRows<Q>(q: Q): Q {
  const t = contextTenantId();
  return t ? (q as unknown as { eq: (column: string, value: string) => Q }).eq("tenant_id", t) : q;
}

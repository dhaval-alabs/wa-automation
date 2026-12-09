// A short-lived cache, keyed by tenant.
//
// Module-level caches are the quiet way multi-tenancy goes wrong. A `let cache`
// holding a value read through db() is correct while there is one business and
// becomes a cross-tenant leak the moment there are two — whichever tenant warms
// it serves its answer to everybody else until the TTL expires, and nothing
// about the code looks wrong.
//
// Three of those were found after the portal was scoped: the WhatsApp daily
// cap override, the Meta messaging limits, and the LeadSquared pause switch.
// All three read tenant-scoped settings and cached them globally. This exists
// so the fix is one call rather than three hand-rolled Maps, and so the next
// one is written correctly without anybody having to remember why.
import { scopeTenantId } from "./tenantstore";

interface Entry<T> { value: T; at: number }

// Keyed by the business the work is for — the same business db() confines
// queries to (tenantstore.scopeTenantId): the context's, else the recorded
// caller's. It was the context's alone, which exists only with the isolation
// switch on; with it off every business shared one entry (9 Dec 2026).
const key = () => scopeTenantId() ?? "-";

export function tenantCache<T>(ttlMs: number) {
  const entries = new Map<string, Entry<T>>();

  return {
    /** The cached value for the current tenant, or undefined. */
    get(): T | undefined {
      const e = entries.get(key() ?? "-");
      if (!e) return undefined;
      if (Date.now() - e.at >= ttlMs) return undefined;
      return e.value;
    },
    set(value: T): T {
      entries.set(key() ?? "-", { value, at: Date.now() });
      return value;
    },
    /** The last value for this tenant whatever its age — for a failed refresh. */
    stale(): T | undefined {
      return entries.get(key() ?? "-")?.value;
    },
    clear(): void { entries.clear(); },
  };
}

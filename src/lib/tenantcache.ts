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
import { currentTenantId } from "./tenantstore";

interface Entry<T> { value: T; at: number }

export function tenantCache<T>(ttlMs: number) {
  const entries = new Map<string, Entry<T>>();

  return {
    /** The cached value for the current tenant, or undefined. */
    get(): T | undefined {
      const e = entries.get(currentTenantId() ?? "-");
      if (!e) return undefined;
      if (Date.now() - e.at >= ttlMs) return undefined;
      return e.value;
    },
    set(value: T): T {
      entries.set(currentTenantId() ?? "-", { value, at: Date.now() });
      return value;
    },
    /** The last value for this tenant whatever its age — for a failed refresh. */
    stale(): T | undefined {
      return entries.get(currentTenantId() ?? "-")?.value;
    },
    clear(): void { entries.clear(); },
  };
}

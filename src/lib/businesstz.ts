// Loading a business's time zone and country (businesslocale.ts) where the
// business is entered, so every clock read after that is in its own time.
//
// businessclock.ts is synchronous and used everywhere (drip windows, broadcast
// pacing, digests, callbacks, the away message). Rather than make all of that
// async, the choice is read ONCE when a request, webhook or cron pass enters a
// business (tenantcontext.ts withTenantIfEnabled → primeBusinessLocale), kept
// for five minutes per business, and handed to the clock through its resolver.
// No business in context, nothing chosen, or the read failing → India, exactly
// as before.

import { db } from "./supabase";
import { ownRows, contextTenantId } from "./tenantfilter";
import { tenantCache } from "./tenantcache";
import { setBusinessTzResolver } from "./businessclock";
import { LOCALE_DEFAULT, LOCALE_SETTING, parseLocale, type BusinessLocale } from "./businesslocale";

// Per business (tenantcache.ts): one business's zone is never served to another.
const cache = tenantCache<BusinessLocale>(5 * 60_000);

setBusinessTzResolver(() => (contextTenantId() ? (cache.get() ?? cache.stale())?.timeZone ?? null : null));

async function read(): Promise<BusinessLocale> {
  const { data, error } = await ownRows(db().from("wa_settings").select("value")).eq("key", LOCALE_SETTING).maybeSingle();
  if (error) throw error;
  return parseLocale((data as { value?: unknown } | null)?.value);
}

/** Read and cache this business's choice. Never throws: a failure keeps India time. */
export async function primeBusinessLocale(): Promise<void> {
  if (!contextTenantId() || cache.get() !== undefined) return;
  try { cache.set(await read()); }
  catch { /* keep any older copy (stale); otherwise the default applies */ }
}

/** This business's choice (fresh read). */
export async function getBusinessLocale(): Promise<BusinessLocale> {
  try { return await read(); } catch { return LOCALE_DEFAULT; }
}

/** Save, and use it straight away in this instance. */
export async function setBusinessLocale(l: BusinessLocale): Promise<void> {
  const { error } = await db().from("wa_settings").upsert({ key: LOCALE_SETTING, value: l, updated_at: new Date().toISOString() }, { onConflict: "tenant_id,key" });
  if (error) throw error;
  if (contextTenantId()) cache.set(l);
}

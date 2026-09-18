// Settings that describe the PLATFORM rather than a business.
//
// wa_settings is tenant-scoped: since 0087 its primary key is (tenant_id, key),
// so every tenant has its own `ai_enabled`, its own alert phone, its own
// everything. That is right for settings a customer edits, and wrong for the
// two or three values that are about the machinery — when the cron last ticked,
// which tenant it should serve first next time. Those are single-valued for the
// whole deployment.
//
// Storing them through the ordinary getSetting/setSetting would put them in
// whichever tenant's context happened to be open, which for a cron tick is
// whichever tenant is being served at that instant. The heartbeat would then be
// one row per tenant and the health card would report the last tenant in the
// rotation rather than the process.
//
// Worse, reading one back OUTSIDE a context would go through the service client
// and see every tenant's row for that key. getSetting ends in maybeSingle(),
// which treats more than one row as an error and returns no data — so the read
// silently yields the fallback rather than the stored value, and does it only
// once a second tenant exists.
//
// So these two functions pin the company tenant explicitly and use the service
// client. Pinning rather than inventing a separate platform table because there
// are two such keys; if that grows, a table with no tenant_id is the better
// answer and this module is where the change would go.
import { serviceDb } from "./supabase";
import { COMPANY_TENANT_ID } from "./tenant";

export async function getPlatformSetting<T>(key: string, fallback: T): Promise<T> {
  const { data } = await serviceDb()
    .from("wa_settings")
    .select("value")
    .eq("key", key)
    .eq("tenant_id", COMPANY_TENANT_ID)   // the row is platform state, not the company's
    .maybeSingle();
  return (data?.value as T) ?? fallback;
}

export async function setPlatformSetting(key: string, value: unknown): Promise<void> {
  const { error } = await serviceDb()
    .from("wa_settings")
    .upsert(
      { key, value, tenant_id: COMPANY_TENANT_ID, updated_at: new Date().toISOString() },
      { onConflict: "tenant_id,key" },
    );
  if (error) throw error;
}

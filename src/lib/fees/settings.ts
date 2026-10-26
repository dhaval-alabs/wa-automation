// A workspace's fee-reminder settings: which number sends, which templates,
// the minimum first part-payment, the Razorpay webhook key, and the connected
// sheet. One row per workspace, created with defaults the first time it is read.
import { randomBytes } from "node:crypto";
import { db } from "../supabase";

export type FeeSettings = {
  tenantId: string;
  sendChannelId: string | null;
  reminderTemplate: string | null;
  balanceTemplate: string | null;
  thanksTemplate: string | null;
  templateLanguage: string;
  minFirstPartialPaise: number;
  webhookKey: string;
  sheetId: string | null;
  sheetTab: string | null;
  sheetVerifiedAt: string | null;
  lastSyncedAt: string | null;
};

// FeeSettings field → column. tenantId and webhookKey are not editable.
const COLUMNS: Partial<Record<keyof FeeSettings, string>> = {
  sendChannelId: "send_channel_id",
  reminderTemplate: "reminder_template",
  balanceTemplate: "balance_template",
  thanksTemplate: "thanks_template",
  templateLanguage: "template_language",
  minFirstPartialPaise: "min_first_partial_paise",
  sheetId: "sheet_id",
  sheetTab: "sheet_tab",
  sheetVerifiedAt: "sheet_verified_at",
  lastSyncedAt: "last_synced_at",
};

function mapSettings(r: Record<string, unknown>): FeeSettings {
  return {
    tenantId: String(r.tenant_id),
    sendChannelId: (r.send_channel_id as string | null) ?? null,
    reminderTemplate: (r.reminder_template as string | null) ?? null,
    balanceTemplate: (r.balance_template as string | null) ?? null,
    thanksTemplate: (r.thanks_template as string | null) ?? null,
    templateLanguage: (r.template_language as string | null) ?? "en",
    minFirstPartialPaise: Number(r.min_first_partial_paise ?? 100),
    webhookKey: String(r.webhook_key),
    sheetId: (r.sheet_id as string | null) ?? null,
    sheetTab: (r.sheet_tab as string | null) ?? null,
    sheetVerifiedAt: (r.sheet_verified_at as string | null) ?? null,
    lastSyncedAt: (r.last_synced_at as string | null) ?? null,
  };
}

export async function getFeeSettings(tenantId: string): Promise<FeeSettings> {
  const read = () => db().from("fee_settings").select("*").eq("tenant_id", tenantId).maybeSingle();
  let { data, error } = await read();
  if (error) throw error;
  if (!data) {
    // 36 hex characters: the secret part of this workspace's Razorpay webhook URL.
    const ins = await db().from("fee_settings").insert({ tenant_id: tenantId, webhook_key: randomBytes(18).toString("hex") });
    // 23505: a concurrent first read created it a moment earlier — use theirs.
    if (ins.error && ins.error.code !== "23505") throw ins.error;
    ({ data, error } = await read());
    if (error) throw error;
    if (!data) throw new Error("Could not create the fee settings for this workspace");
  }
  return mapSettings(data as Record<string, unknown>);
}

export async function saveFeeSettings(tenantId: string, patch: Partial<FeeSettings>): Promise<FeeSettings> {
  await getFeeSettings(tenantId);
  const row: Record<string, unknown> = { updated_at: new Date().toISOString() };
  for (const [k, v] of Object.entries(patch)) {
    const col = COLUMNS[k as keyof FeeSettings];
    if (col) row[col] = v;
  }
  const { error } = await db().from("fee_settings").update(row).eq("tenant_id", tenantId);
  if (error) throw error;
  return getFeeSettings(tenantId);
}

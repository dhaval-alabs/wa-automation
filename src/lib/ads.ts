// Meta Marketing API — campaign insights and controls for the Ads tab, plus
// Click-to-WhatsApp lead attribution from our own contacts data.
//
// Token: META_ADS_ACCESS_TOKEN when set, else the WhatsApp system-user token
// (regenerate it with ads_management + ads_read added). The ad account id is
// portal-configurable (wa_settings key "ads_account", env fallback).

import { getSetting, setSetting } from "./store";
import { db } from "./supabase";

const GRAPH = "https://graph.facebook.com/v22.0";

export async function getAdsAccountId(): Promise<string> {
  const saved = await getSetting<{ accountId?: string }>("ads_account", {});
  return (saved.accountId ?? process.env.META_AD_ACCOUNT_ID ?? "").replace(/^act_/, "").trim();
}

export async function setAdsAccountId(accountId: string): Promise<void> {
  await setSetting("ads_account", { accountId: accountId.replace(/^act_/, "").trim() });
}

function adsToken(): string | undefined {
  return process.env.META_ADS_ACCESS_TOKEN || process.env.META_WA_ACCESS_TOKEN;
}

async function graphGet(path: string, params: Record<string, string> = {}): Promise<{ ok: boolean; data?: Record<string, unknown>; error?: string }> {
  const token = adsToken();
  if (!token) return { ok: false, error: "No Meta access token configured" };
  const qs = new URLSearchParams(params).toString();
  try {
    const r = await fetch(`${GRAPH}/${path}${qs ? `?${qs}` : ""}`, { headers: { Authorization: `Bearer ${token}` }, cache: "no-store" });
    const d = (await r.json().catch(() => ({}))) as Record<string, unknown>;
    if (!r.ok) return { ok: false, error: ((d?.error as Record<string, unknown>)?.message as string) || `HTTP ${r.status}` };
    return { ok: true, data: d };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

async function graphPost(path: string, params: Record<string, string>): Promise<{ ok: boolean; error?: string }> {
  const token = adsToken();
  if (!token) return { ok: false, error: "No Meta access token configured" };
  try {
    const r = await fetch(`${GRAPH}/${path}`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams(params).toString(),
    });
    const d = (await r.json().catch(() => ({}))) as Record<string, unknown>;
    if (!r.ok) return { ok: false, error: ((d?.error as Record<string, unknown>)?.message as string) || `HTTP ${r.status}` };
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

export interface AdAccountInfo { name: string; currency: string; status: number }

export interface AdCampaign {
  id: string;
  name: string;
  effectiveStatus: string;       // ACTIVE | PAUSED | ...
  objective: string;
  dailyBudget: number | null;    // major currency units (Meta stores minor)
  spend: number;
  impressions: number;
  clicks: number;
  ctr: number;
  cpc: number;
  conversations: number;         // Meta's "messaging conversations started"
}

export type DatePreset = "today" | "last_7d" | "last_30d";

export async function getAdAccount(accountId: string): Promise<{ ok: boolean; account?: AdAccountInfo; error?: string }> {
  const r = await graphGet(`act_${accountId}`, { fields: "name,currency,account_status" });
  if (!r.ok || !r.data) return { ok: false, error: r.error };
  return { ok: true, account: { name: r.data.name as string, currency: r.data.currency as string, status: r.data.account_status as number } };
}

export async function listAdCampaigns(accountId: string, preset: DatePreset): Promise<{ ok: boolean; campaigns: AdCampaign[]; error?: string }> {
  const r = await graphGet(`act_${accountId}/campaigns`, {
    fields: `name,effective_status,objective,daily_budget,insights.date_preset(${preset}){spend,impressions,clicks,ctr,cpc,actions}`,
    limit: "50",
  });
  if (!r.ok || !r.data) return { ok: false, campaigns: [], error: r.error };
  const rows = (r.data.data as Record<string, unknown>[]) ?? [];
  const campaigns = rows.map(c => {
    const ins = ((c.insights as Record<string, unknown>)?.data as Record<string, unknown>[])?.[0] ?? {};
    const actions = (ins.actions as { action_type: string; value: string }[]) ?? [];
    const convs = actions.find(a => a.action_type.includes("messaging_conversation_started"))?.value ?? "0";
    return {
      id: c.id as string,
      name: c.name as string,
      effectiveStatus: (c.effective_status as string) ?? "UNKNOWN",
      objective: ((c.objective as string) ?? "").replace(/^OUTCOME_/, ""),
      dailyBudget: c.daily_budget ? Number(c.daily_budget) / 100 : null,
      spend: Number(ins.spend ?? 0),
      impressions: Number(ins.impressions ?? 0),
      clicks: Number(ins.clicks ?? 0),
      ctr: Number(ins.ctr ?? 0),
      cpc: Number(ins.cpc ?? 0),
      conversations: Number(convs),
    };
  });
  return { ok: true, campaigns };
}

export async function setCampaignStatus(campaignId: string, status: "ACTIVE" | "PAUSED"): Promise<{ ok: boolean; error?: string }> {
  return graphPost(campaignId, { status });
}

export async function setCampaignDailyBudget(campaignId: string, dailyBudgetMajor: number): Promise<{ ok: boolean; error?: string }> {
  return graphPost(campaignId, { daily_budget: String(Math.round(dailyBudgetMajor * 100)) });
}

// ── CTWA attribution from our own data ────────────────────────────────────────
// The webhook stamps contacts arriving from a Click-to-WhatsApp ad with
// ad_id / ad_headline attributes. A "lead" = the contact went on to share at
// least one real detail (email or any non-ad attribute via AI/flows/forms).
export interface AdAttribution { adId: string; headline: string; contacts: number; leads: number }

export async function adAttribution(): Promise<AdAttribution[]> {
  const { data } = await db().from("contacts")
    .select("email, attributes")
    .not("attributes->>ad_id", "is", null)
    .limit(5000);
  const byAd = new Map<string, AdAttribution>();
  for (const row of (data ?? []) as { email: string | null; attributes: Record<string, string> | null }[]) {
    const attrs = row.attributes ?? {};
    const adId = attrs.ad_id;
    if (!adId) continue;
    const entry = byAd.get(adId) ?? { adId, headline: attrs.ad_headline || `Ad ${adId}`, contacts: 0, leads: 0 };
    entry.contacts++;
    const hasDetails = !!row.email || Object.keys(attrs).some(k => !k.startsWith("ad_"));
    if (hasDetails) entry.leads++;
    byAd.set(adId, entry);
  }
  return [...byAd.values()].sort((a, b) => b.contacts - a.contacts);
}

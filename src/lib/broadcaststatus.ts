// Where broadcasts sent through the API stand, per person, in the same words the
// portal uses (deliverystatus.ts). Read by GET /api/broadcast/status, which the
// fee sheet calls to fill its "Delivery Status" and "What it means" columns.
//
// The business is always the API key's, passed in by the route. Every query
// names it explicitly: production runs with database isolation off, so a
// campaign id or series from another business must simply not be found.

import { db } from "./supabase";
import { pageAll, idChunks } from "./pagedselect";
import { isSeriesKey } from "./series";
import { collapseRecipients, loadLogRows, withMeaning } from "./campaignrecipients";
import { deliveryMeaning } from "./deliverystatus";

export const MAX_CAMPAIGN_IDS = 50;
export const MAX_DAYS = 30;
const DEFAULT_DAYS = 7;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface StatusQuery { campaignIds: string[]; series: string | null; days: number }

/** ?campaignId=<id>&campaignId=<id>… and/or ?series=<key>&days=<1-30>. */
export function parseStatusQuery(url: URL): StatusQuery | { error: string } {
  const p = url.searchParams;
  const campaignIds = [...new Set(p.getAll("campaignId").map(s => s.trim()).filter(Boolean))];
  if (campaignIds.some(id => !UUID.test(id))) return { error: "campaignId must be a broadcast id, as returned when it was sent." };
  if (campaignIds.length > MAX_CAMPAIGN_IDS) return { error: `Ask for at most ${MAX_CAMPAIGN_IDS} campaignId values at once.` };
  const rawSeries = p.get("series")?.trim() || null;
  if (rawSeries && !isSeriesKey(rawSeries)) return { error: "series must be lowercase letters, digits and dashes, at most 60 characters." };
  const rawDays = p.get("days");
  const days = rawDays == null || rawDays === "" ? DEFAULT_DAYS : Number(rawDays);
  if (!Number.isInteger(days) || days < 1 || days > MAX_DAYS) return { error: `days must be a whole number from 1 to ${MAX_DAYS}.` };
  if (!campaignIds.length && !rawSeries) return { error: "Give a campaignId or series." };
  return { campaignIds, series: rawSeries, days };
}

export interface PersonStatus {
  phone: string;
  name: string;
  /** Waiting / Sent / Delivered / Read / Failed / Skipped */
  status: string;
  meaning: string;
  sentAt: string | null;
  deliveredAt: string | null;
  readAt: string | null;
}
export interface CampaignStatus { campaignId: string; name: string; createdAt: string; recipients: PersonStatus[] }

interface CampaignRow { id: string; name: string | null; created_at: string }
interface QueueRow { campaign_id: string; phone: string; recipient_name: string | null }

const last10 = (p: string) => (p || "").replace(/\D/g, "").slice(-10);

// "Retry failed" sends a new run named "<run> · retry" in the same series
// (retry-failed/route.ts; a retry of a retry keeps that name). Its result
// belongs to the run it retried: the fee sheet points at the original run.
const RETRY_SUFFIX = " · retry";
const baseName = (n: string | null) => (n ?? "").replace(/ · retry$/, "");

/** The business's own matching broadcasts, newest first, each person in words. */
export async function broadcastStatuses(tenantId: string, q: StatusQuery, now: number = Date.now()): Promise<CampaignStatus[]> {
  if (!tenantId) throw new Error("No business for this request.");   // the route checks too: never read unscoped

  let cq = db().from("wa_campaigns").select("id, name, created_at").eq("tenant_id", tenantId);
  if (q.campaignIds.length) cq = cq.in("id", q.campaignIds);
  // A series looks back `days`; ids asked for by name are answered however old.
  if (q.series) {
    cq = cq.eq("series", q.series);
    if (!q.campaignIds.length) cq = cq.gte("created_at", new Date(now - q.days * 86_400_000).toISOString());
  }
  const { data, error } = await cq.order("created_at", { ascending: false }).limit(MAX_CAMPAIGN_IDS);
  if (error) throw error;
  const campaigns = (data ?? []) as CampaignRow[];
  if (!campaigns.length) return [];

  // Each run's own retries: same business, the retry name, sent after it.
  const retryNames = [...new Set(campaigns.map(c => baseName(c.name)).filter(Boolean).map(n => n + RETRY_SUFFIX))];
  let retries: CampaignRow[] = [];
  if (retryNames.length) {
    const r = await db().from("wa_campaigns").select("id, name, created_at").eq("tenant_id", tenantId).in("name", retryNames);
    if (r.error) throw r.error;
    retries = (r.data ?? []) as CampaignRow[];
  }
  const groupOf = new Map<string, Set<string>>(campaigns.map(c => [c.id, new Set([c.id, ...retries
    .filter(x => x.id !== c.id && baseName(c.name) && x.name === baseName(c.name) + RETRY_SUFFIX && x.created_at > c.created_at)
    .map(x => x.id)])]));
  const ids = [...new Set([...groupOf.values()].flatMap(g => [...g]))];

  // Ids from the business's own campaigns only, so these rows are its own.
  const logs = await loadLogRows(ids);
  const waiting: QueueRow[] = [];
  for (const part of idChunks(ids)) {
    waiting.push(...await pageAll<QueueRow>(() =>
      db().from("wa_send_queue").select("campaign_id, phone, recipient_name")
        .eq("tenant_id", tenantId).in("campaign_id", part).eq("status", "pending").order("id") as never,
    { label: "broadcast_status_queue" }));
  }

  return campaigns.map(c => {
    const group = groupOf.get(c.id)!;
    const people: PersonStatus[] = collapseRecipients(logs.filter(l => group.has(l.campaign_id))).map(r => {
      const m = withMeaning(r, now);
      return { phone: r.phone, name: r.name, status: m.word, meaning: m.meaning, sentAt: r.sentAt, deliveredAt: r.deliveredAt, readAt: r.readAt };
    });
    // Still in the queue and not yet in the log: not sent yet.
    const seen = new Set(people.map(p => last10(p.phone)));
    for (const w of waiting) {
      const k = last10(w.phone);
      if (!group.has(w.campaign_id) || !k || seen.has(k)) continue;
      seen.add(k);
      const m = deliveryMeaning({ status: "pending" }, now);
      people.push({ phone: w.phone, name: (w.recipient_name ?? "").trim(), status: m.word, meaning: m.meaning, sentAt: null, deliveredAt: null, readAt: null });
    }
    return { campaignId: c.id, name: c.name ?? "", createdAt: c.created_at, recipients: people };
  });
}

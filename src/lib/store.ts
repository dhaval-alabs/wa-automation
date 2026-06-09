import { db } from "./supabase";

// ── Types ────────────────────────────────────────────────────────────────────
export type CampaignStatus = "draft" | "scheduled" | "sending" | "sent" | "partial" | "failed";
export type AutoTrigger = "contact_added" | "tag_added" | "api_event";

export interface Contact {
  id: string;
  phone: string;
  name: string;
  email: string | null;
  tags: string[];
  status: "active" | "optedout";
  source: string | null;
  createdAt: string;
}

export interface Campaign {
  id: string;
  name: string | null;
  templateName: string;
  languageCode: string;
  variables: string[];
  headerImageUrl: string | null;
  audience: { mode: "all" | "tag" | "recipients"; tag?: string } | null;
  status: CampaignStatus;
  totalRecipients: number;
  sentCount: number;
  failedCount: number;
  errorSummary: string | null;
  scheduledFor: string | null;
  autoSendEnabled: boolean;
  autoSendTrigger: AutoTrigger | null;
  triggerKey: string | null;
  delayValue: number;
  delayUnit: "minutes" | "hours" | "days";
  createdAt: string;
  sentAt: string | null;
}

const digits = (p: string) => (p || "").replace(/\D/g, "");
const last10 = (p: string) => digits(p).slice(-10);

function mapCampaign(r: Record<string, unknown>): Campaign {
  return {
    id: r.id as string,
    name: (r.name as string | null) ?? null,
    templateName: r.template_name as string,
    languageCode: r.language_code as string,
    variables: (r.variables as string[]) ?? [],
    headerImageUrl: (r.header_image_url as string | null) ?? null,
    audience: (r.audience as Campaign["audience"]) ?? null,
    status: r.status as CampaignStatus,
    totalRecipients: (r.total_recipients as number) ?? 0,
    sentCount: (r.sent_count as number) ?? 0,
    failedCount: (r.failed_count as number) ?? 0,
    errorSummary: (r.error_summary as string | null) ?? null,
    scheduledFor: (r.scheduled_for as string | null) ?? null,
    autoSendEnabled: (r.auto_send_enabled as boolean) ?? false,
    autoSendTrigger: (r.auto_send_trigger as AutoTrigger | null) ?? null,
    triggerKey: (r.trigger_key as string | null) ?? null,
    delayValue: (r.delay_value as number) ?? 0,
    delayUnit: (r.delay_unit as Campaign["delayUnit"]) ?? "minutes",
    createdAt: r.created_at as string,
    sentAt: (r.sent_at as string | null) ?? null,
  };
}

function mapContact(r: Record<string, unknown>): Contact {
  return {
    id: r.id as string,
    phone: r.phone as string,
    name: (r.name as string) ?? "",
    email: (r.email as string | null) ?? null,
    tags: (r.tags as string[]) ?? [],
    status: r.status as Contact["status"],
    source: (r.source as string | null) ?? null,
    createdAt: r.created_at as string,
  };
}

// ── Contacts ──────────────────────────────────────────────────────────────────
export async function upsertContacts(
  rows: { phone: string; name?: string; email?: string; tags?: string[] }[],
  source = "import",
): Promise<{ inserted: number; skipped: number }> {
  const clean = rows
    .map(r => ({ phone: digits(r.phone), name: (r.name ?? "").trim(), email: r.email?.trim() || null, tags: r.tags ?? [], status: "active", source }))
    .filter(r => r.phone.length >= 10);
  if (clean.length === 0) return { inserted: 0, skipped: rows.length };
  const { data, error } = await db()
    .from("contacts")
    .upsert(clean, { onConflict: "phone", ignoreDuplicates: true })
    .select("id");
  if (error) throw error;
  const inserted = data?.length ?? 0;
  return { inserted, skipped: rows.length - inserted };
}

export async function listContacts(opts: { tag?: string | null; search?: string | null; limit?: number; offset?: number } = {}): Promise<{ data: Contact[]; total: number }> {
  let q = db().from("contacts").select("*", { count: "exact" }).order("created_at", { ascending: false });
  if (opts.tag) q = q.contains("tags", [opts.tag]);
  if (opts.search) q = q.or(`name.ilike.%${opts.search}%,phone.ilike.%${opts.search}%`);
  const limit = Math.min(500, opts.limit ?? 100);
  q = q.range(opts.offset ?? 0, (opts.offset ?? 0) + limit - 1);
  const { data, error, count } = await q;
  if (error) throw error;
  return { data: (data ?? []).map(mapContact), total: count ?? 0 };
}

// Recipients for a broadcast audience (active contacts only).
export async function recipientsForAudience(audience: { mode: "all" | "tag"; tag?: string }): Promise<{ phone: string; fullName: string }[]> {
  let q = db().from("contacts").select("phone, name").eq("status", "active");
  if (audience.mode === "tag" && audience.tag) q = q.contains("tags", [audience.tag]);
  const { data, error } = await q.limit(50000);
  if (error) throw error;
  return (data ?? []).map(r => ({ phone: r.phone as string, fullName: (r.name as string) ?? "" }));
}

export async function getContactByPhone(phone: string): Promise<Contact | null> {
  const { data } = await db().from("contacts").select("*").eq("phone", digits(phone)).maybeSingle();
  return data ? mapContact(data as Record<string, unknown>) : null;
}

export async function countContacts(): Promise<number> {
  const { count } = await db().from("contacts").select("*", { count: "exact", head: true }).eq("status", "active");
  return count ?? 0;
}

// ── Opt-outs ──────────────────────────────────────────────────────────────────
export async function addOptout(phone: string, reason?: string): Promise<void> {
  await db().from("wa_optouts").upsert({ phone: last10(phone), reason: reason ?? null }, { onConflict: "phone" });
  await db().from("contacts").update({ status: "optedout" }).eq("phone", digits(phone));
}

export async function removeOptout(phone: string): Promise<void> {
  await db().from("wa_optouts").delete().eq("phone", last10(phone));
  await db().from("contacts").update({ status: "active" }).eq("phone", digits(phone));
}

export async function listOptouts(): Promise<{ phone: string; reason: string | null; createdAt: string }[]> {
  const { data } = await db().from("wa_optouts").select("*").order("created_at", { ascending: false });
  return (data ?? []).map(r => ({ phone: r.phone as string, reason: (r.reason as string | null) ?? null, createdAt: r.created_at as string }));
}

export async function optoutSet(): Promise<Set<string>> {
  const { data } = await db().from("wa_optouts").select("phone");
  return new Set((data ?? []).map(r => last10(r.phone as string)));
}

// ── Campaigns ─────────────────────────────────────────────────────────────────
export async function createCampaign(p: Partial<Campaign> & { templateName: string }): Promise<Campaign> {
  const { data, error } = await db().from("wa_campaigns").insert({
    name: p.name ?? null,
    template_name: p.templateName,
    language_code: p.languageCode ?? "en_US",
    variables: p.variables ?? [],
    header_image_url: p.headerImageUrl ?? null,
    audience: p.audience ?? null,
    status: p.status ?? "draft",
    total_recipients: p.totalRecipients ?? 0,
    scheduled_for: p.scheduledFor ?? null,
    auto_send_enabled: p.autoSendEnabled ?? false,
    auto_send_trigger: p.autoSendTrigger ?? null,
    trigger_key: p.triggerKey ?? null,
    delay_value: p.delayValue ?? 0,
    delay_unit: p.delayUnit ?? "minutes",
  }).select().single();
  if (error) throw error;
  return mapCampaign(data as Record<string, unknown>);
}

export async function getCampaign(id: string): Promise<Campaign | null> {
  const { data } = await db().from("wa_campaigns").select("*").eq("id", id).maybeSingle();
  return data ? mapCampaign(data as Record<string, unknown>) : null;
}

export async function listCampaigns(): Promise<Campaign[]> {
  const { data, error } = await db().from("wa_campaigns").select("*").eq("auto_send_enabled", false).order("created_at", { ascending: false }).limit(50);
  if (error) throw error;
  return (data ?? []).map(r => mapCampaign(r as Record<string, unknown>));
}

export async function updateCampaign(id: string, p: Partial<{ status: CampaignStatus; sentCount: number; failedCount: number; errorSummary: string | null; sentAt: string | null; totalRecipients: number; scheduledFor: string | null }>): Promise<void> {
  const row: Record<string, unknown> = {};
  if (p.status !== undefined) row.status = p.status;
  if (p.sentCount !== undefined) row.sent_count = p.sentCount;
  if (p.failedCount !== undefined) row.failed_count = p.failedCount;
  if (p.errorSummary !== undefined) row.error_summary = p.errorSummary;
  if (p.sentAt !== undefined) row.sent_at = p.sentAt;
  if (p.totalRecipients !== undefined) row.total_recipients = p.totalRecipients;
  if (p.scheduledFor !== undefined) row.scheduled_for = p.scheduledFor;
  const { error } = await db().from("wa_campaigns").update(row).eq("id", id);
  if (error) throw error;
}

export async function getDueScheduledCampaigns(limit = 25): Promise<Campaign[]> {
  const { data } = await db().from("wa_campaigns").select("*").eq("status", "scheduled").lte("scheduled_for", new Date().toISOString()).limit(limit);
  return (data ?? []).map(r => mapCampaign(r as Record<string, unknown>));
}

// ── Auto-send configs ───────────────────────────────────────────────────────
export async function getAutoSend(trigger: AutoTrigger, triggerKey: string | null): Promise<Campaign | null> {
  let q = db().from("wa_campaigns").select("*").eq("auto_send_enabled", true).eq("auto_send_trigger", trigger);
  if (triggerKey) q = q.eq("trigger_key", triggerKey);
  const { data } = await q.order("created_at", { ascending: false }).limit(1).maybeSingle();
  return data ? mapCampaign(data as Record<string, unknown>) : null;
}

export async function listAutomations(): Promise<Campaign[]> {
  const { data } = await db().from("wa_campaigns").select("*").eq("auto_send_enabled", true).order("created_at", { ascending: false });
  return (data ?? []).map(r => mapCampaign(r as Record<string, unknown>));
}

export async function disableAutomation(id: string): Promise<void> {
  await db().from("wa_campaigns").update({ auto_send_enabled: false }).eq("id", id);
}

// ── Queue ─────────────────────────────────────────────────────────────────────
export async function enqueue(campaignId: string, recipients: { phone: string; fullName: string }[]): Promise<number> {
  const seen = new Set<string>();
  const rows = recipients
    .filter(r => { const k = last10(r.phone); if (!k || seen.has(k)) return false; seen.add(k); return digits(r.phone).length >= 10; })
    .map(r => ({ campaign_id: campaignId, phone: digits(r.phone), recipient_name: r.fullName ?? "", status: "pending" }));
  if (rows.length === 0) return 0;
  const { data, error } = await db().from("wa_send_queue").upsert(rows, { onConflict: "campaign_id,phone", ignoreDuplicates: true }).select("id");
  if (error) throw error;
  return data?.length ?? 0;
}

export async function claimPending(campaignId: string, limit: number): Promise<{ id: string; phone: string; fullName: string }[]> {
  const { data } = await db().from("wa_send_queue").select("id, phone, recipient_name").eq("campaign_id", campaignId).eq("status", "pending").order("created_at").limit(limit);
  return (data ?? []).map(r => ({ id: r.id as string, phone: r.phone as string, fullName: (r.recipient_name as string) ?? "" }));
}

export async function markQueue(ids: string[], status: "sent" | "failed" | "skipped"): Promise<void> {
  if (ids.length === 0) return;
  await db().from("wa_send_queue").update({ status, processed_at: new Date().toISOString() }).in("id", ids);
}

export async function countPending(campaignId: string): Promise<number> {
  const { count } = await db().from("wa_send_queue").select("*", { count: "exact", head: true }).eq("campaign_id", campaignId).eq("status", "pending");
  return count ?? 0;
}

export async function countQueueTotal(campaignId: string): Promise<number> {
  const { count } = await db().from("wa_send_queue").select("*", { count: "exact", head: true }).eq("campaign_id", campaignId).neq("status", "cancelled");
  return count ?? 0;
}

export async function campaignsWithPending(): Promise<string[]> {
  const { data } = await db().from("wa_send_queue").select("campaign_id").eq("status", "pending").limit(1000);
  return [...new Set((data ?? []).map(r => r.campaign_id as string))];
}

// ── Send log ──────────────────────────────────────────────────────────────────
export async function insertLog(entries: { campaignId: string; phone: string; recipientName: string; status: "sent" | "failed" | "skipped"; errorDetail?: string; metaMessageId?: string }[]): Promise<void> {
  if (entries.length === 0) return;
  await db().from("wa_send_log").insert(entries.map(e => ({
    campaign_id: e.campaignId, phone: e.phone, recipient_name: e.recipientName,
    status: e.status, error_detail: e.errorDetail ?? null, meta_message_id: e.metaMessageId ?? null,
  })));
}

export async function logCounts(campaignId: string): Promise<{ sent: number; failed: number; delivered: number; read: number }> {
  const { data } = await db().from("wa_send_log").select("phone, status").eq("campaign_id", campaignId);
  const rank: Record<string, number> = { read: 4, delivered: 3, sent: 2, failed: 1, skipped: 0 };
  const best = new Map<string, string>();
  for (const r of data ?? []) {
    const k = last10(r.phone as string), s = r.status as string;
    const cur = best.get(k);
    if (cur === undefined || (rank[s] ?? -1) > (rank[cur] ?? -1)) best.set(k, s);
  }
  let sent = 0, failed = 0, delivered = 0, read = 0;
  for (const s of best.values()) {
    if (s === "read") { read++; delivered++; sent++; }
    else if (s === "delivered") { delivered++; sent++; }
    else if (s === "sent") sent++;
    else if (s === "failed") failed++;
  }
  return { sent, failed, delivered, read };
}

export async function updateLogByMessageId(metaMessageId: string, status: "delivered" | "read", at: string): Promise<void> {
  const row: Record<string, unknown> = { status };
  if (status === "delivered") row.delivered_at = at;
  if (status === "read") { row.read_at = at; row.delivered_at = at; }
  await db().from("wa_send_log").update(row).eq("meta_message_id", metaMessageId);
}

export async function dailySentCount(): Promise<number> {
  const since = new Date(); since.setHours(0, 0, 0, 0);
  const { count } = await db().from("wa_send_log").select("*", { count: "exact", head: true }).gte("sent_at", since.toISOString()).in("status", ["sent", "delivered", "read"]);
  return count ?? 0;
}

// ── Scheduled (auto-send) ─────────────────────────────────────────────────────
export async function scheduleSend(p: { campaignId: string; contactId: string | null; phone: string; recipientName: string; trigger: string; sendAfter: string }): Promise<void> {
  await db().from("wa_scheduled_sends").insert({
    campaign_id: p.campaignId, contact_id: p.contactId, phone: digits(p.phone),
    recipient_name: p.recipientName, trigger: p.trigger, send_after: p.sendAfter, status: "pending",
  });
}

export async function getDueScheduledSends(limit = 150): Promise<{ id: string; campaignId: string; phone: string; recipientName: string }[]> {
  const { data } = await db().from("wa_scheduled_sends").select("id, campaign_id, phone, recipient_name").eq("status", "pending").lte("send_after", new Date().toISOString()).order("send_after").limit(limit);
  return (data ?? []).map(r => ({ id: r.id as string, campaignId: r.campaign_id as string, phone: r.phone as string, recipientName: (r.recipient_name as string) ?? "" }));
}

export async function markScheduled(id: string, status: "sent" | "skipped" | "failed", error?: string): Promise<void> {
  await db().from("wa_scheduled_sends").update({ status, error: error ?? null, processed_at: new Date().toISOString() }).eq("id", id);
}

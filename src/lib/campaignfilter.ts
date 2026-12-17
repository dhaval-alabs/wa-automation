// Filter chats and contacts by campaign (4 Dec): everyone a broadcast, a drip or
// an automatic message went out to, in Live Chat and in Contacts.
//
// Nothing joins a contact to the messages it was sent, so the campaign's people
// come from its send log, by phone, and the chats and contacts are read for
// those phones in chunks (a URL holds about 200), inside this business. The
// campaign's phones are kept per business for two minutes: Live Chat refreshes
// every 10 seconds.

import { db } from "./supabase";
import { ownRows } from "./tenantfilter";
import { pageAll, idChunks } from "./pagedselect";
import { tenantCache } from "./tenantcache";
import { scopeFor } from "./campaignscope";
import { mapContact, mapConversation, conversationActivityAt, type Contact, type Conversation, type ConvStatus, type ContactAttrFilter } from "./store";

const PHONE_CHUNK = 200;
// phone → when the campaign first reached them, per campaign, per business.
const reachCache = tenantCache<Map<string, Map<string, string>>>(120_000);

/** Pure: the phones a campaign actually went out to (sent, delivered or read), once each. */
export function reachedPhones(rows: { phone: string; status: string }[]): Set<string> {
  return new Set(rows.filter(r => ["sent", "delivered", "read"].includes(r.status)).map(r => r.phone).filter(Boolean));
}

export { campaignOptionLabel } from "./campaignlabel";

/** Pure: the Contacts screen's simple filters, applied to a campaign's contacts. */
export interface CampaignContactFilters {
  search?: string | null; tag?: string | null; status?: string | null; source?: string | null;
  createdFrom?: string | null; createdTo?: string | null; attrs?: ContactAttrFilter[];
}

export function matchesContactFilters(
  c: Pick<Contact, "name" | "phone" | "tags" | "status"> & Partial<Pick<Contact, "source" | "createdAt" | "attributes">>,
  f: CampaignContactFilters,
): boolean {
  if (f.source && c.source !== f.source) return false;
  if (f.createdFrom && (c.createdAt ?? "") < f.createdFrom) return false;
  if (f.createdTo && (c.createdAt ?? "") > `${f.createdTo}T23:59:59.999Z`) return false;
  for (const a of f.attrs ?? []) {
    const v = String(c.attributes?.[a.key] ?? "").toLowerCase(), want = a.value.toLowerCase();
    if (a.op === "is" && v !== want) return false;
    if (a.op === "is_not" && v === want) return false;
    if (a.op === "contains" && !v.includes(want)) return false;
  }
  const q = (f.search ?? "").trim().toLowerCase();
  if (q && !c.name.toLowerCase().includes(q) && !c.phone.includes(q.replace(/\D/g, "") || "\u0000")) return false;
  if (f.tag?.trim() && !c.tags.includes(f.tag.trim())) return false;
  if (f.status === "active" && c.status !== "active") return false;
  if (f.status === "optedout" && c.status !== "optedout") return false;
  return true;
}

/** When the campaign (or a History series, "series:<key>") first reached each phone. Empty for an unknown campaign. */
export async function campaignReach(ref: string): Promise<Map<string, string>> {
  const map = reachCache.get() ?? reachCache.set(new Map());
  const hit = map.get(ref);
  if (hit) return hit;
  const scope = await scopeFor(ref);     // only this business's campaigns
  if (!scope) return new Map();
  const rows: { phone: string; status: string; sent_at: string | null }[] = [];
  for (const part of idChunks(scope.ids)) {
    rows.push(...await pageAll<{ phone: string; status: string; sent_at: string | null }>(
      () => ownRows(db().from("wa_send_log").select("phone, status, sent_at")).in("campaign_id", part).order("id") as never,
      { cap: 200_000, label: "campaign_filter_phones" }));
  }
  const reached = reachedPhones(rows);
  const out = new Map<string, string>();
  for (const r of rows) {
    if (!reached.has(r.phone) || !r.sent_at || !["sent", "delivered", "read"].includes(r.status)) continue;
    const cur = out.get(r.phone);
    if (!cur || r.sent_at < cur) out.set(r.phone, r.sent_at);
  }
  map.set(ref, out);
  return out;
}

/** The phones a campaign went out to. */
export async function campaignPhones(ref: string): Promise<string[]> {
  return [...(await campaignReach(ref)).keys()];
}

// Every chat's few columns, kept per business for 15 seconds: a campaign's
// chats are picked from these by phone, and only the ones shown are read in full.
export type ConvLite = { id: string; phone: string; channel_id: string | null; status: string; needs_reply: boolean; bot_enabled: boolean; last_inbound_at: string | null; last_outbound_at: string | null };
const convLiteCache = tenantCache<ConvLite[]>(15_000);

/** Live Chat: the chats of people this campaign reached, newest activity first. */
/** Every chat's few columns (cached per business for 15 s). */
export async function conversationLite(): Promise<ConvLite[]> {
  return convLiteCache.get() ?? convLiteCache.set(await pageAll<ConvLite>(
    () => ownRows(db().from("wa_conversations").select("id, phone, channel_id, status, needs_reply, bot_enabled, last_inbound_at, last_outbound_at")).order("id") as never,
    { cap: 100_000, label: "campaign_filter_convs" }));
}

/** Each person's latest message to us, by last ten digits (for "read it but didn't reply"). */
export async function lastInboundByPhone(): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  for (const c of await conversationLite()) {
    if (!c.last_inbound_at) continue;
    const k = (c.phone || "").replace(/\D/g, "").slice(-10);
    const cur = out.get(k);
    if (!cur || c.last_inbound_at > cur) out.set(k, c.last_inbound_at);
  }
  return out;
}

export async function conversationsForCampaign(ref: string, opts: {
  channelIds: string[] | null; status?: ConvStatus | null; only?: "needs_reply" | "escalated" | "bot_off" | "ai_replied" | null; limit?: number;
  /** Only people who wrote to us after the campaign reached them. */
  repliedOnly?: boolean;
}): Promise<Conversation[]> {
  if (opts.channelIds && opts.channelIds.length === 0) return [];
  const reach = await campaignReach(ref);
  if (!reach.size) return [];
  const lite = await conversationLite();
  const allowed = opts.channelIds ? new Set(opts.channelIds) : null;
  const at = (c: ConvLite) => conversationActivityAt({ lastInboundAt: c.last_inbound_at, lastOutboundAt: c.last_outbound_at });
  const ids = lite.filter(c => reach.has(c.phone)
      && (!opts.repliedOnly || (!!c.last_inbound_at && c.last_inbound_at > (reach.get(c.phone) ?? "")))
      && (!allowed || (c.channel_id !== null && allowed.has(c.channel_id)))
      && (!opts.status || c.status === opts.status)
      && (opts.only !== "needs_reply" || c.needs_reply)
      && (opts.only !== "escalated" || c.status === "escalated")
      && (opts.only !== "bot_off" || !c.bot_enabled))
    .sort((a, b) => at(b) - at(a)).slice(0, opts.limit ?? 150).map(c => c.id);
  if (!ids.length) return [];
  const { data, error } = await ownRows(db().from("wa_conversations").select("*")).in("id", ids);
  if (error) throw error;
  // "The AI replied" is read from the full rows: the lite list above names its
  // columns, and last_ai_reply_at (0138) may not exist yet.
  if (opts.only === "ai_replied") {
    const keep = new Set(((data ?? []) as Record<string, unknown>[]).filter(r => r.last_ai_reply_at).map(r => r.id as string));
    ids.splice(0, ids.length, ...ids.filter(id => keep.has(id)));
  }
  return (data ?? []).map(r => mapConversation(r as Record<string, unknown>))
    .sort((a, b) => conversationActivityAt(b) - conversationActivityAt(a));
}

// A campaign's contacts (the columns the filters read), per business for a
// minute, so paging and searching inside one campaign don't re-read thousands.
const contactLiteCache = tenantCache<Map<string, Record<string, unknown>[]>>(60_000);

/** Contacts: this campaign's people, newest first, with the screen's search, tag and status applied. */
export async function contactsForCampaign(ref: string, opts: CampaignContactFilters & { offset?: number; limit?: number }): Promise<{ data: Contact[]; total: number }> {
  // Only what the filters read; the page shown is then read in full.
  const cols = `id, phone, name, tags, status, source, created_at${opts.attrs?.length ? ", attributes" : ""}`;
  const cacheKey = `${ref}|${opts.attrs?.length ? "attrs" : "plain"}`;
  const byRef = contactLiteCache.get() ?? contactLiteCache.set(new Map());
  let lite = byRef.get(cacheKey);
  if (!lite) {
    const phones = await campaignPhones(ref);
    const chunks: string[][] = [];
    for (let i = 0; i < phones.length; i += PHONE_CHUNK) chunks.push(phones.slice(i, i + PHONE_CHUNK));
    lite = [];
    for (let i = 0; i < chunks.length; i += 6) {
      const parts = await Promise.all(chunks.slice(i, i + 6).map(async ch => {
        const { data, error } = await ownRows(db().from("contacts").select(cols)).in("phone", ch);
        if (error) throw error;
        return (data ?? []) as unknown as Record<string, unknown>[];
      }));
      for (const p of parts) lite.push(...p);
    }
    byRef.set(cacheKey, lite);
  }
  const matched = lite.map(r => ({
    id: r.id as string, phone: r.phone as string, name: (r.name as string) ?? "", tags: (r.tags as string[]) ?? [],
    status: ((r.status as string) === "optedout" ? "optedout" : "active") as Contact["status"],
    source: (r.source as string | null) ?? null, createdAt: (r.created_at as string) ?? "", attributes: (r.attributes as Record<string, string>) ?? {},
  })).filter(c => matchesContactFilters(c, opts)).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  const offset = opts.offset ?? 0;
  const pageIds = matched.slice(offset, offset + (opts.limit ?? 25)).map(c => c.id);
  if (!pageIds.length) return { data: [], total: matched.length };
  const { data, error } = await ownRows(db().from("contacts").select("*")).in("id", pageIds);
  if (error) throw error;
  const full = new Map((data ?? []).map(r => [(r as { id: string }).id, mapContact(r as Record<string, unknown>)]));
  return { data: pageIds.map(id => full.get(id)).filter((c): c is Contact => !!c), total: matched.length };
}

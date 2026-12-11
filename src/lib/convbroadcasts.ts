// The broadcasts and automatic messages a lead received, shown in their chat.
//
// A broadcast, and every rule's message, goes out through the campaign path and
// is kept in the send log only (wa_send_log); a drip or a portal template is also
// written to the chat. So Live Chat showed a lead's reply with nothing above it,
// and nobody could tell which template they were answering (3 Dec).
//
// Read from the send log when a chat opens rather than copied into the chat: one
// record, past broadcasts included, nothing to keep in step. Each one shows as
// the lead saw it: the template's text with their own values (from the queue for
// a broadcast, from the rule send for an automatic message), its image, which
// broadcast it was, and whether it was delivered, read or failed.

import { db } from "./supabase";
import { ownRows } from "./tenantfilter";
import { credsFor } from "./channels";
import { renderTemplateBody } from "./whatsapp";
import type { ConvMessage } from "./store";
import { roundCampaignRules } from "./rulerounds";
import { explainSendFailure } from "./sendfailure";

const MAX_SENDS = 50;
/** How late an older send's recorded time can be (a batch saved at its end). */
const BATCH_SAVE_LAG_MS = 5 * 60_000;
const RULE_PREFIX = "API rule: ";

export interface SendLogRow { id: string; campaign_id: string; status: string; sent_at: string | null; meta_message_id: string | null; error_detail: string | null }
export interface CampaignRow { id: string; name: string | null; template_name: string; header_image_url: string | null; channel_id: string | null; language_code?: string | null; variables?: string[] | null }

/**
 * "{name}" → the lead's first name, as the broadcast filled it when it was sent.
 * A detail the queue didn't keep ({{contact.attr.x}}) reads "…", never the token.
 */
export function fillNamePlaceholder(vars: readonly string[], fullName: string): string[] {
  const first = String(fullName ?? "").trim().split(/\s+/)[0] || "there";
  return vars.map(v => String(v ?? "").replace(/\{name\}/gi, first).replace(/\{\{\s*(?:contact\.(?:email|attr\.[^{}]+?)|file\.[^{}]+?)\s*\}\}/g, "…"));
}

export type SendKind = "broadcast" | "automatic" | "drip";
const DRIP_PREFIX = "Drip: ";

/** What sent it: a drip (its hidden campaign), a rule's automatic message, or a broadcast. */
export function sendKind(campaignName: string | null | undefined, isRule: boolean): SendKind {
  const n = String(campaignName ?? "");
  if (n.startsWith(DRIP_PREFIX)) return "drip";
  if (isRule || n.startsWith(RULE_PREFIX)) return "automatic";
  return "broadcast";
}

/** `template "rnr_03_about_us"`: what a drip send was logged as when its text couldn't be filled in. */
export function templatePlaceholderName(body: string): string | null {
  const m = /^template "([A-Za-z0-9_]{1,512})"$/.exec(String(body ?? "").trim());
  return m ? m[1] : null;
}

/** A template's text shown without its values: each blank reads as "…". */
export const tidyUnfilled = (text: string): string => text.replace(/\{\{[^}]+\}\}/g, "…");

/** Pure: one send-log row → a chat message. */
export function toBroadcastMessage(row: SendLogRow, c: CampaignRow, rendered: string | null, isRule: boolean): ConvMessage {
  const kind = sendKind(c.name, isRule);
  const name = (c.name ?? c.template_name).replace(new RegExp(`^(${RULE_PREFIX}|${DRIP_PREFIX})`), "");
  return {
    id: `bc:${row.id}`, role: "assistant", source: "bot",
    body: rendered ?? `Template "${c.template_name}"`,
    createdAt: row.sent_at ?? "",
    channelId: c.channel_id, mediaUrl: c.header_image_url ?? null, mediaType: c.header_image_url ? "image/jpeg" : null,
    metaMessageId: row.meta_message_id,
    broadcast: { name, template: c.template_name, status: row.status, kind, error: row.error_detail ?? null },
  };
}

/** The chat's messages and the broadcasts, in time order; a send already in the chat is not shown twice. */
export function mergeTimeline(chat: ConvMessage[], broadcasts: ConvMessage[]): ConvMessage[] {
  // A send already in the chat (a drip, a portal template) keeps the chat's own
  // text and gains the label: which drip or broadcast it was, and how it went.
  const byMeta = new Map(broadcasts.filter(b => b.metaMessageId).map(b => [b.metaMessageId as string, b]));
  const inChat = new Set(chat.map(m => m.metaMessageId).filter(Boolean) as string[]);
  chat = chat.map(m => {
    const b = m.metaMessageId ? byMeta.get(m.metaMessageId) : undefined;
    return b && !m.broadcast ? { ...m, broadcast: b.broadcast } : m;
  });
  const extra = broadcasts.filter(b => !b.metaMessageId || !inChat.has(b.metaMessageId));
  // Older sends were stamped when their batch was SAVED, minutes after they went
  // out. A lead's message in the few minutes before that stamp can only be a
  // reply to it, so the broadcast is placed just before that message.
  const sortAt = new Map<string, number>();
  for (const b of extra) {
    const t = Date.parse(b.createdAt);
    const replies = chat.filter(m => m.role === "user").map(m => Date.parse(m.createdAt)).filter(x => x < t && t - x <= BATCH_SAVE_LAG_MS);
    sortAt.set(b.id, replies.length ? Math.min(...replies) - 1 : t);
  }
  const at = (m: ConvMessage) => sortAt.get(m.id) ?? Date.parse(m.createdAt);
  return [...chat, ...extra].sort((a, b) => at(a) - at(b));
}

export interface DeliveryLogRow { meta_message_id: string | null; status: string; error_detail: string | null }

/**
 * Meta's delivery report on each message sent outside a campaign — an RNR
 * nudge, a drip step, a reply. Broadcast bubbles already carry theirs.
 *
 * Meta can ACCEPT a send and then refuse to deliver it (131049, its
 * per-person marketing cap). Without this the chat showed an ordinary sent
 * bubble and the counsellor believed the lead had it (8 Dec 2026).
 */
export function attachDelivery(messages: ConvMessage[], logs: DeliveryLogRow[]): ConvMessage[] {
  const byMeta = new Map(logs.filter(l => l.meta_message_id).map(l => [l.meta_message_id as string, l]));
  return messages.map(m => {
    if (m.role !== "assistant" || m.broadcast || !m.metaMessageId) return m;
    const l = byMeta.get(m.metaMessageId);
    if (!l) return m;
    const why = l.status === "failed" ? explainSendFailure(l.error_detail) : null;
    return { ...m, delivery: { status: l.status, reason: why?.reason ?? null, fix: why?.fix ?? null } };
  });
}

/** attachDelivery with the reports read from the send log. Never throws: a chat without reports still opens. */
export async function deliveryFor(messages: ConvMessage[]): Promise<ConvMessage[]> {
  try {
    const ids = [...new Set(messages
      .filter(m => m.role === "assistant" && !m.broadcast && m.metaMessageId)
      .map(m => m.metaMessageId as string))].slice(-300);
    const logs: DeliveryLogRow[] = [];
    for (let i = 0; i < ids.length; i += 100) {
      const { data } = await ownRows(db().from("wa_send_log").select("meta_message_id, status, error_detail"))
        .in("meta_message_id", ids.slice(i, i + 100));
      logs.push(...((data ?? []) as DeliveryLogRow[]));
    }
    return logs.length ? attachDelivery(messages, logs) : messages;
  } catch {
    return messages;
  }
}

/** The broadcasts this person received from this business, newest 50, as chat messages. Throws only on a read error. */
export async function broadcastMessagesFor(phone: string, leadName: string): Promise<ConvMessage[]> {
  const digits = String(phone ?? "").replace(/\D/g, "");
  if (digits.length < 10) return [];
  const variants = [...new Set([digits, digits.slice(-10), `+${digits}`])];
  const { data: logs, error } = await ownRows(db().from("wa_send_log").select("id, campaign_id, status, sent_at, meta_message_id, error_detail, phone"))
    .in("phone", variants).not("sent_at", "is", null).order("sent_at", { ascending: false }).limit(MAX_SENDS);
  if (error) throw error;
  if (!logs?.length) return [];
  const rows = logs as (SendLogRow & { phone: string })[];
  const ids = [...new Set(rows.map(r => r.campaign_id))];

  const phones = [...new Set(rows.map(r => r.phone))];
  // These four depend only on the send rows, so they are asked together.
  const [{ data: camps }, { data: rules }, roundRules, { data: queued }] = await Promise.all([
    ownRows(db().from("wa_campaigns").select("id, name, template_name, header_image_url, channel_id, language_code, variables")).in("id", ids),
    // An automatic message's own values live on the rule send; a broadcast's in its queue.
    ownRows(db().from("wa_api_rules").select("id, campaign_id, channel_id")).in("campaign_id", ids),
    // A round's campaign (rulerounds.ts) reads its values from the rule that sent it.
    roundCampaignRules().catch(() => new Map<string, string>()),
    ownRows(db().from("wa_send_queue").select("campaign_id, phone, variables")).in("campaign_id", ids).in("phone", phones),
  ]);
  const byId = new Map(((camps ?? []) as CampaignRow[]).map(c => [c.id, c]));
  const ruleByCampaign = new Map(((rules ?? []) as { id: string; campaign_id: string; channel_id: string | null }[]).map(r => [r.campaign_id, r]));
  const roundIds = ids.filter(id => roundRules.has(id) && !ruleByCampaign.has(id));
  if (roundIds.length) {
    const { data: rr } = await ownRows(db().from("wa_api_rules").select("id, campaign_id, channel_id")).in("id", [...new Set(roundIds.map(id => roundRules.get(id)!))]);
    const byId = new Map(((rr ?? []) as { id: string; campaign_id: string; channel_id: string | null }[]).map(r => [r.id, r]));
    for (const id of roundIds) { const r = byId.get(roundRules.get(id)!); if (r) ruleByCampaign.set(id, r); }
  }
  const queueVars = new Map(((queued ?? []) as { campaign_id: string; phone: string; variables: string[] | null }[]).map(q => [`${q.campaign_id}|${q.phone}`, q.variables]));
  const ruleIds = [...new Set([...ruleByCampaign.values()].map(r => r.id))];
  const ruleSends = ruleIds.length
    ? (((await ownRows(db().from("wa_rule_sends").select("rule_id, variables, processed_at")).in("rule_id", ruleIds).in("phone", [digits, ...phones]).eq("status", "sent").order("processed_at", { ascending: false }).limit(200)).data ?? []) as { rule_id: string; variables: string[] | null; processed_at: string | null }[])
    : [];

  const creds = credsOnce();
  const built = await Promise.all(rows.map(async r => {
    const c = byId.get(r.campaign_id);
    if (!c) return null;
    const rule = ruleByCampaign.get(r.campaign_id);
    let vars: string[] | null = queueVars.get(`${r.campaign_id}|${r.phone}`) ?? null;
    if (!vars && rule) {
      // The rule send nearest to this message.
      const t = Date.parse(r.sent_at ?? "");
      const near = ruleSends.filter(s => s.rule_id === rule.id)
        .sort((a, b) => Math.abs(Date.parse(a.processed_at ?? "") - t) - Math.abs(Date.parse(b.processed_at ?? "") - t))[0];
      vars = near?.variables ?? null;
    }
    const params = fillNamePlaceholder(vars ?? c.variables ?? [], leadName);
    const rendered = sendKind(c.name, !!rule) === "drip" ? null : await renderTemplateBody(c.template_name, c.language_code ?? undefined, params, await creds(c.channel_id ?? rule?.channel_id ?? null));
    return toBroadcastMessage(r, { ...c, channel_id: c.channel_id ?? rule?.channel_id ?? null }, rendered, !!rule);
  }));
  return built.filter((m): m is ConvMessage => m !== null);
}

/**
 * Chat lines still reading `template "name"` (a drip send whose text could not
 * be filled in at the time) show the template's own text instead, with "…" for
 * the values that were not kept. Never throws; a line it can't fill stays.
 */
export async function fillTemplatePlaceholders(messages: ConvMessage[]): Promise<ConvMessage[]> {
  // One lookup per sending number, not per line, and all at once. Looked up
  // line by line, ten drip lines cost ten database round trips (~1 s).
  const creds = credsOnce();
  return Promise.all(messages.map(async m => {
    const name = m.role === "assistant" ? templatePlaceholderName(m.body) : null;
    if (!name) return m;
    try {
      const text = await renderTemplateBody(name, undefined, [], await creds(m.channelId ?? null));
      return text ? { ...m, body: tidyUnfilled(text) } : m;
    } catch { return m; }
  }));
}

/** credsFor, asked once per number for the life of one request. Never throws. */
function credsOnce(): (channelId: string | null) => Promise<Awaited<ReturnType<typeof credsFor>> | undefined> {
  const seen = new Map<string, Promise<Awaited<ReturnType<typeof credsFor>> | undefined>>();
  return channelId => {
    const k = channelId ?? "";
    let p = seen.get(k);
    if (!p) { p = credsFor(channelId).catch(() => undefined); seen.set(k, p); }
    return p;
  };
}

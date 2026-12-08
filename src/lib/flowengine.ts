// Chatbot flow engine — executes drag-and-drop flows built in /admin (Flows tab).
//
// Runs BEFORE the Knowledge Router/AI in the webhook: if a flow handles the
// message, the AI stays silent; if not (no trigger, no option match), the
// message falls through to the RAG assistant — a smarter fallback than the
// "I didn't understand" dead-ends in AiSensy/Interakt.
//
// Graph model (stored as jsonb on wa_flows.graph):
//   nodes: [{ id, type, position:{x,y}, data:{...} }]
//   edges: [{ id, source, sourceHandle?, target }]
// Node types: start | message | buttons | list | media | ask | condition |
//             hours | tag | webhook | product | agent | handoff | end

import { db } from "./supabase";
import { ownRows } from "./tenantfilter";
import { workspaceId } from "./workspace";
import {
  sendText, sendButtons, sendList, sendMedia, sendProduct, sendProductList, sendCtaUrl, sendCarouselTemplate, sendTemplateSingle, fetchTemplates,
} from "./whatsapp";
import { sendWaFormMessage, getWaFormDef, fieldSlug } from "./waforms";
import { sendIgMessage, sendIgQuickReplies } from "./instagram";
import { sendFbMessage, sendFbMedia, sendFbQuickReplies } from "./messenger";
import { getChannel, noAutomation, whatsappChannelOrMain, type Channel, type ChannelCreds } from "./channels";
import {
  appendConvMessage, touchOutbound, setConversationStatus,
  setContactAttributes, getContactByPhone, claimReply, setConversationAgent, setConversationKbTag,
  addContactTag, takeArmedFlow, setConversationName, setConversationLeadPhone, upsertContacts, updateContactProfile,
  landCapturedLead, formLinkForWaba, logSendFailure,
} from "./store";
import { recordFormSent, recordFormSubmitted, markFormAbandoned } from "./formresponses";
import { isAiEnabled, getFlowNudge, getFlowReminders } from "./messaging-settings";
import { syncLeadProfile, pushWaActivity } from "./leadsquared";
import { looksLikeCity } from "./llm";
import { getProduct } from "./commerce";
import { safeFetch } from "./ssrf";
import { channelLabel, type Platform } from "./channel-label";
import { startBooking, continueBooking, bookTexts, type BookState } from "./booking";

// Options whose label reads like a human-handoff request — used to auto-escalate
// when such a button is left unconnected in the builder (instead of dead-ending).
const AGENT_OPT_RE = /\b(agent|human|representative|support|person|talk to|speak to|connect)\b/i;

// The contact tag a captured lead gets for the channel it talked on.
const channelTag = (kind?: string) =>
  kind === "webchat" ? "web-chat" : kind === "instagram" ? "instagram" : kind === "messenger" ? "messenger" : "whatsapp";

export interface FlowNode {
  id: string;
  type: string;
  position: { x: number; y: number };
  data: Record<string, unknown>;
}
export interface FlowEdge { id: string; source: string; sourceHandle?: string | null; target: string }
export interface FlowGraph { nodes: FlowNode[]; edges: FlowEdge[] }
// A flow's platform is stored as the channel kind(s) it runs on. A multi-channel
// flow stores a comma-separated SET, e.g. "whatsapp,messenger,webchat". Legacy
// single values and keywords still resolve: "all" = every kind, "both" = WhatsApp
// + Instagram. (Free text — the app validates; the DB check was dropped in 0049.)
export type FlowPlatform = string;
export const FLOW_PLATFORM_KINDS = ["whatsapp", "instagram", "messenger", "webchat"] as const;

// Expand a stored platform value into the set of channel kinds it runs on.
export function platformKinds(value: string | null | undefined): Set<string> {
  const v = (value ?? "").trim();
  if (!v) return new Set(["whatsapp"]);     // historic default — NOT every channel
  if (v === "all") return new Set(FLOW_PLATFORM_KINDS);
  if (v === "both") return new Set(["whatsapp", "instagram"]);
  return new Set(v.split(",").map(s => s.trim()).filter(Boolean));
}

// Does a flow that targets `target` run on a channel of kind `kind`?
export function flowRunsOn(target: string, kind: string): boolean {
  return platformKinds(target).has(kind);
}

export interface Flow {
  id: string; name: string; active: boolean; triggerKeywords: string[];
  platform: FlowPlatform;       // which channel kind(s) this flow runs on
  channelId: string | null;     // legacy single-channel scope (kept in sync with channelIds; null = unscoped)
  channelIds: string[];         // scope to these specific numbers/accounts (empty = every channel of that platform)
  primaryKbTag: string | null;  // AI in this flow answers from KB docs with this tag first
  graph: FlowGraph; createdAt: string; updatedAt: string;
}

// A flow runs on a given channel when it's unscoped (no channelIds → every
// channel of its platform) or that channel is in its set. No channel context
// (the simulator passes none) always matches so test runs aren't excluded.
export function flowAllowsChannel(flow: Pick<Flow, "channelIds" | "channelId">, channel?: { id: string } | null): boolean {
  if (!channel) return true;
  const ids = flow.channelIds.length ? flow.channelIds : (flow.channelId ? [flow.channelId] : []);
  return ids.length === 0 || ids.includes(channel.id);
}

const SESSION_TTL_MS = 24 * 3600 * 1000;
const MAX_STEPS = 25;                       // loop guard per inbound message
const norm = (s: string) => (s || "").toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, " ").replace(/\s+/g, " ").trim();

// ── CRUD ──────────────────────────────────────────────────────────────────────
function mapFlow(r: Record<string, unknown>): Flow {
  return {
    id: r.id as string, name: r.name as string, active: (r.active as boolean) ?? false,
    triggerKeywords: (r.trigger_keywords as string[]) ?? [],
    platform: (r.platform as Flow["platform"]) ?? "whatsapp",
    channelId: (r.channel_id as string | null) ?? null,
    channelIds: (r.channel_ids as string[] | null) ?? ((r.channel_id as string | null) ? [r.channel_id as string] : []),
    primaryKbTag: (r.primary_kb_tag as string | null) ?? null,
    graph: (r.graph as FlowGraph) ?? { nodes: [], edges: [] },
    createdAt: r.created_at as string, updatedAt: r.updated_at as string,
  };
}

// ── Whose flows ───────────────────────────────────────────────────────────────
//
// Every flow read and write names the business it is for. The company runs on
// the unconfined service client (tenantcontext.ts runAsCompany), and with
// enforcement off everybody does — so an unfiltered listFlows() in a company
// webhook (WhatsApp, Instagram, Messenger, web chat) matched ANOTHER business's
// trigger keywords, ran its graph to the company's customers, and its
// "webhook" node POSTed the company's contacts to that business's URL. An
// armed or ad-bound flow id from another business ran the same way.
//
// The business is workspace.ts workspaceId(): the context's tenant, else the
// caller recorded for this request (set even with enforcement off), else the
// company. "Else the company" is the cron's single unscoped pass and the
// company's own webhook with enforcement off — where every row carries the
// company's id by the column default, so the filter hides nothing of theirs.
// It can only ever narrow to ONE business; it never widens to all.
function flowOwner(): string {
  return workspaceId();
}

export async function listFlows(): Promise<Flow[]> {
  const { data } = await db().from("wa_flows").select("*").eq("tenant_id", flowOwner()).order("created_at", { ascending: false });
  return (data ?? []).map(r => mapFlow(r as Record<string, unknown>));
}

export async function getFlow(id: string): Promise<Flow | null> {
  const { data } = await db().from("wa_flows").select("*").eq("id", id).eq("tenant_id", flowOwner()).maybeSingle();
  return data ? mapFlow(data as Record<string, unknown>) : null;
}

export async function createFlow(name: string): Promise<Flow> {
  const starter: FlowGraph = {
    nodes: [{ id: "start", type: "start", position: { x: 60, y: 200 }, data: {} }],
    edges: [],
  };
  // Filed under the business explicitly, not by the column default: with
  // enforcement off the default is the company, so another business's new flow
  // would have become the company's (and fired on the company's numbers).
  const { data, error } = await db().from("wa_flows").insert({ name, graph: starter, tenant_id: flowOwner() }).select().single();
  if (error) throw error;
  return mapFlow(data as Record<string, unknown>);
}

export async function updateFlow(id: string, p: Partial<{ name: string; active: boolean; triggerKeywords: string[]; platform: FlowPlatform; channelId: string | null; channelIds: string[]; primaryKbTag: string | null; graph: FlowGraph }>): Promise<void> {
  const patch: Record<string, unknown> = { updated_at: new Date().toISOString() };
  if (p.name !== undefined) patch.name = p.name;
  if (p.active !== undefined) patch.active = p.active;
  if (p.triggerKeywords !== undefined) patch.trigger_keywords = p.triggerKeywords.map(k => norm(k)).filter(Boolean);
  if (p.platform !== undefined) patch.platform = p.platform;
  // channelIds is the source of truth; keep the legacy single channel_id in sync
  // (one selection → that id, otherwise null) so any old reader still behaves.
  if (p.channelIds !== undefined) {
    patch.channel_ids = p.channelIds.length ? p.channelIds : null;
    patch.channel_id = p.channelIds.length === 1 ? p.channelIds[0] : null;
  } else if (p.channelId !== undefined) {
    patch.channel_id = p.channelId;
    patch.channel_ids = p.channelId ? [p.channelId] : null;
  }
  if (p.primaryKbTag !== undefined) patch.primary_kb_tag = p.primaryKbTag || null;
  if (p.graph !== undefined) patch.graph = p.graph;
  // Only this business's flow — an id alone reached any business's on the
  // company's unconfined client.
  const owner = flowOwner();
  let { error } = await db().from("wa_flows").update(patch).eq("id", id).eq("tenant_id", owner);
  // channel_ids is the newest optional column (0056). If it's missing, retry
  // WITHOUT it but KEEP the legacy channel_id (which predates 0056 and still
  // carries single-channel scope) plus platform/primary_kb_tag — so scoping a
  // flow to one number keeps working before the migration is applied. Only a
  // MULTI-number selection genuinely needs 0056; say so loudly.
  if (error && "channel_ids" in patch) {
    const triedMultiChannel = Array.isArray(patch.channel_ids) && patch.channel_ids.length > 1;
    delete patch.channel_ids;
    ({ error } = await db().from("wa_flows").update(patch).eq("id", id).eq("tenant_id", owner));
    if (!error && triedMultiChannel) throw new Error("Running a flow on multiple specific numbers needs migration 0056_flow_channels.sql applied, then save again.");
  }
  // Older optional columns missing (much older DB) — save the rest, but never
  // let an Instagram flow silently persist as WhatsApp-only: without the column
  // it would read back as "whatsapp" and never trigger on IG. Fail loudly.
  if (error && ("channel_id" in patch || "platform" in patch || "primary_kb_tag" in patch)) {
    const triedPlatform = typeof patch.platform === "string" && patch.platform !== "whatsapp";
    delete patch.channel_id; delete patch.platform; delete patch.primary_kb_tag;
    ({ error } = await db().from("wa_flows").update(patch).eq("id", id).eq("tenant_id", owner));
    if (!error && triedPlatform) throw new Error("This flow's platform setting needs the wa_flows.platform migrations applied (0021 + 0033 + 0046 + 0048 + 0049_flow_platform_multi.sql), then save again.");
  }
  if (error) throw error;
}

export async function deleteFlow(id: string): Promise<void> {
  const { error } = await db().from("wa_flows").delete().eq("id", id).eq("tenant_id", flowOwner());
  if (error) throw error;
}

// ── Sessions ──────────────────────────────────────────────────────────────────
interface Session { conversationId: string; flowId: string; currentNode: string; state: Record<string, unknown> }

async function getSession(convKey: string): Promise<Session | null> {
  const { data } = await db().from("wa_flow_sessions").select("*").eq("conversation_id", convKey).maybeSingle();
  if (!data) return null;
  if (Date.now() - new Date(data.updated_at as string).getTime() > SESSION_TTL_MS) {
    await endSession(convKey);
    return null;
  }
  return { conversationId: convKey, flowId: data.flow_id as string, currentNode: data.current_node as string, state: (data.state as Record<string, unknown>) ?? {} };
}

async function saveSession(convKey: string, flowId: string, nodeId: string, state: Record<string, unknown>): Promise<void> {
  await db().from("wa_flow_sessions").upsert(
    { conversation_id: convKey, flow_id: flowId, current_node: nodeId, state, updated_at: new Date().toISOString() },
    { onConflict: "conversation_id" },
  );
}

export async function endSession(convKey: string): Promise<void> {
  await db().from("wa_flow_sessions").delete().eq("conversation_id", convKey);
}

/** Whether a chatbot flow is mid-conversation here (an expired session counts as over). */
export async function inFlow(convKey: string): Promise<boolean> {
  return (await getSession(convKey)) !== null;
}

// ── Sender abstraction: real WhatsApp vs dry-run simulator ───────────────────
export interface FlowSender {
  // Which channel this sender talks to — lets nodes that only exist on one
  // platform (e.g. a native WhatsApp form) degrade properly elsewhere.
  kind?: "whatsapp" | "instagram" | "messenger" | "webchat" | "dry";
  text(body: string): Promise<{ id?: string; error?: string }>;
  buttons(body: string, buttons: { id: string; title: string }[]): Promise<{ id?: string; error?: string }>;
  list(body: string, buttonText: string, sections: { title: string; rows: { id: string; title: string; description?: string }[] }[]): Promise<{ id?: string; error?: string }>;
  media(kind: "image" | "video" | "document", url: string, caption?: string): Promise<{ id?: string; error?: string }>;
  product(body: string, catalogId: string, productId: string): Promise<{ id?: string; error?: string }>;
  // Custom product card: image + body + a button you label (vs the native
  // catalog card whose button Meta controls). buttonUrl is required by WhatsApp.
  productCard(body: string, imageUrl: string | null, buttonText: string, buttonUrl: string): Promise<{ id?: string; error?: string }>;
  productList(header: string, body: string, catalogId: string, sections: { title: string; productRetailerIds: string[] }[]): Promise<{ id?: string; error?: string }>;
  template(templateName: string, lang: string, bodyParams: string[], headerImageUrl?: string): Promise<{ id?: string; error?: string }>;
  carouselTemplate(templateName: string, lang: string, bubbleParams: string[], cards: { mediaUrl: string; kind?: "image" | "video"; bodyParams?: string[] }[]): Promise<{ id?: string; error?: string }>;
  waform(body: string, cta: string, formId: string): Promise<{ id?: string; error?: string }>;
}

// Cross-WABA template fallback. An approved WhatsApp template belongs to the WABA
// it was created on; a number on a DIFFERENT WABA (e.g. shared in via partner
// access) can't send it and Meta rejects it. Read the template's BODY copy from
// its OWN WABA (default creds — that's where the portal manages templates), fill
// {{n}} with the flow's params, and return it so the flow can send it as a plain
// message instead (flows run in-window, so free-form text delivers). null when the
// template/body can't be read (e.g. the template lives on yet another WABA).
async function templateBodyFallback(name: string, lang: string, params: string[]): Promise<string | null> {
  try {
    const tpls = await fetchTemplates();   // default (home-WABA) creds — where templates are managed
    const norm2 = (s: string) => (s || "").toLowerCase().replace(/[_-]/g, "");
    const tpl = tpls.find(t => t.name === name && norm2(t.language) === norm2(lang)) ?? tpls.find(t => t.name === name);
    const body = tpl?.components?.find(c => c.type === "BODY")?.text;
    if (!body) return null;
    return body.replace(/\{\{\s*(\d+)\s*\}\}/g, (_m, n) => params[Number(n) - 1] ?? "").trim() || null;
  } catch { return null; }
}

// Degrade a rejected (cross-WABA) template to plain text: send its body copy plus
// the header / first-card image (public URLs — not WABA-scoped). No-op with a
// warning when the body can't be read.
async function templateFallbackSend(send: FlowSender, name: string, lang: string, params: string[], imageUrl?: string): Promise<void> {
  const text = await templateBodyFallback(name, lang, params);
  if (!text) { console.warn(`[flow] template ${name} send failed cross-WABA and body unreadable — skipping node`); return; }
  if (imageUrl) await send.media("image", imageUrl).catch(() => undefined);
  await send.text(text);
}

function realSender(conversationId: string, phone: string, channel?: ChannelCreds): FlowSender {
  // Full Channel rows carry an id (per-message channel log, 0057); bare env
  // creds don't — the log column just stays null in single-number mode.
  const channelId = (channel as { id?: string } | undefined)?.id ?? null;
  const log = async (body: string, metaId?: string) => {
    if (!metaId) return;
    await appendConvMessage({ conversationId, role: "assistant", body, metaId, source: "bot", channelId }).catch(() => undefined);
    await touchOutbound(conversationId, body).catch(() => undefined);
    // Every flow message lands on the LSQ timeline too (queue-backed) — flows
    // were the biggest CRM blind spot: the whole scripted conversation was
    // invisible to counselors inside LeadSquared.
    void pushWaActivity({ phone, direction: "outbound", body, via: "bot" });
  };
  return {
    kind: "whatsapp",
    async text(body) { const r = await sendText(phone, body, channel); await log(body, r.id); return r; },
    async buttons(body, buttons) { const r = await sendButtons(phone, body, buttons, channel); await log(`${body}\n[buttons: ${buttons.map(b => b.title).join(" | ")}]`, r.id); return r; },
    async list(body, buttonText, sections) { const r = await sendList(phone, body, buttonText, sections, channel); await log(`${body}\n[list: ${sections.flatMap(s => s.rows.map(x => x.title)).join(" | ")}]`, r.id); return r; },
    async media(kind, url, caption) { const r = await sendMedia(phone, kind, url, caption, channel); await log(`[${kind}] ${caption ?? url}`, r.id); return r; },
    async product(body, catalogId, productId) { const r = await sendProduct(phone, body, catalogId, productId, channel); await log(`[product ${productId}] ${body}`, r.id); return r; },
    async productCard(body, imageUrl, buttonText, buttonUrl) { const r = await sendCtaUrl(phone, body, buttonText, buttonUrl, channel, imageUrl ?? undefined); await log(`[product card] ${body}\n[${buttonText}] ${buttonUrl}`, r.id); return r; },
    async productList(header, body, catalogId, sections) { const r = await sendProductList(phone, header, body, catalogId, sections, channel); await log(`${body}\n[catalog: ${sections.flatMap(s => s.productRetailerIds).length} products]`, r.id); return r; },
    async template(templateName, lang, bodyParams, headerImageUrl) { const r = await sendTemplateSingle(phone, templateName, lang, bodyParams, channel, headerImageUrl); await log(`[template: ${templateName}${bodyParams.length ? ` · ${bodyParams.join(", ")}` : ""}]`, r.id); return r; },
    async carouselTemplate(templateName, lang, bubbleParams, cards) { const r = await sendCarouselTemplate(phone, templateName, lang, bubbleParams, cards, channel); await log(`[carousel template: ${templateName} · ${cards.length} cards]`, r.id); return r; },
    async waform(body, cta, formId) {
      // A form lives on one WABA. If this number is on another WABA, send the
      // copy replicated there via "Publish to all numbers" (wa_form_links); with
      // no copy (or single-number mode) the original id is used, and a rejection
      // still falls back to chat Q&A in the node handler.
      const targetWaba = channel?.wabaId;
      const resolvedId = targetWaba ? ((await formLinkForWaba(formId, targetWaba).catch(() => null)) ?? formId) : formId;
      const r = await sendWaFormMessage(phone, { formId: resolvedId, bodyText: body, cta }, channel);
      await log(`${body}\n[form: ${cta}]`, r.id);
      return r;
    },
  };
}

// Instagram sender — menu options render as tappable QUICK REPLIES (up to 13,
// titles ≤20 chars). If the options don't fit that (too many / too long), we
// fall back to a numbered text menu. Either way matchOption resolves the tap or
// the typed number. Sends respect the 24h window (the flow runs right after the
// inbound, so it's open).

// A Meta quick-reply title is capped at 20 chars. Truncate a longer label for
// DISPLAY only — the tap carries the option's payload/id, so matchOption still
// resolves the choice. This keeps tappable buttons instead of dropping a
// long-labelled menu to a plain numbered list.
function clipTitle(t: string): string {
  const s = (t || "").trim();
  return s.length > 20 ? s.slice(0, 19).trimEnd() + "…" : s;
}
function igSender(conversationId: string, phone: string, channel: Channel): FlowSender {
  const creds = { igUserId: channel.igUserId ?? "", token: channel.token };
  const log = async (body: string, metaId?: string) => {
    if (!metaId) return;
    await appendConvMessage({ conversationId, role: "assistant", body, metaId, source: "bot", channelId: channel.id }).catch(() => undefined);
    await touchOutbound(conversationId, body).catch(() => undefined);
  };
  const sendIg = async (body: string): Promise<{ id?: string; error?: string }> => {
    const r = await sendIgMessage(creds, phone, body, { lastInboundAt: new Date().toISOString() });
    if (r.error) await logSendFailure(conversationId, channel.id, r.error);
    await log(body, r.messageId);
    return { id: r.messageId, error: r.error };
  };
  const numberedMenu = (body: string, opts: string[]) => sendIg(opts.length ? `${body}\n\n${opts.map((t, i) => `${i + 1}. ${t}`).join("\n")}` : body);
  // Tappable chips. Long labels are truncated for display (not dropped to text),
  // so the menu still gets buttons; only >13 options (IG's max) or an API rejection
  // falls back to a numbered text menu.
  const chips = async (body: string, options: { id: string; title: string }[]): Promise<{ id?: string; error?: string }> => {
    if (options.length === 0) return sendIg(body);
    if (options.length > 13) return numberedMenu(body, options.map(o => o.title));
    const r = await sendIgQuickReplies(creds, phone, body, options.map(o => ({ title: clipTitle(o.title), payload: o.id })), { lastInboundAt: new Date().toISOString() });
    if (!r.ok) return numberedMenu(body, options.map(o => o.title));   // fallback if rejected
    await log(`${body}\n[options: ${options.map(o => o.title).join(" | ")}]`, r.messageId);
    return { id: r.messageId };
  };
  return {
    kind: "instagram",
    async text(body) { return sendIg(body); },
    async buttons(body, buttons) { return chips(body, buttons); },
    async list(body, _buttonText, sections) { return chips(body, sections.flatMap(s => s.rows.map(r => ({ id: r.id, title: r.title })))); },
    async media(_kind, url, caption) { return sendIg(caption ? `${caption}\n${url}` : url); },
    async product(body) { return sendIg(body); },
    async productCard(body, _imageUrl, buttonText, buttonUrl) { return sendIg(`${body}\n${buttonText}: ${buttonUrl}`); },
    // Instagram has no catalog/template messages — send the bubble text so the
    // flow still says something instead of going silent.
    async productList(header, body) { return sendIg([header, body].filter(s => s?.trim()).join("\n") || "Have a look:"); },
    async template(_templateName, _lang, bodyParams) { return bodyParams.length ? sendIg(bodyParams.join(" ")) : { id: "ig_noop" }; },
    async carouselTemplate(_templateName, _lang, bubbleParams) { return bubbleParams.length ? sendIg(bubbleParams.join(" ")) : { id: "ig_noop" }; },
    async waform(body, cta) { return sendIg(`${body}\n(${cta})`); },
  };
}

// Facebook Messenger sender — mirrors igSender. Menu options render as tappable
// QUICK REPLIES (≤13, titles ≤20 chars); when they don't fit, fall back to a
// numbered text menu (matchOption resolves the tapped payload or the typed
// number). Sends respect the 24h window (the flow runs right after the inbound,
// so it's open). conv.phone holds the PSID; creds come from the Page channel.
function fbSender(conversationId: string, phone: string, channel: Channel): FlowSender {
  const creds = { pageId: channel.pageId ?? "", token: channel.token };
  const now = () => new Date().toISOString();
  const log = async (body: string, metaId?: string) => {
    if (!metaId) return;
    await appendConvMessage({ conversationId, role: "assistant", body, metaId, source: "bot", channelId: channel.id }).catch(() => undefined);
    await touchOutbound(conversationId, body).catch(() => undefined);
  };
  const sendFb = async (body: string): Promise<{ id?: string; error?: string }> => {
    const r = await sendFbMessage(creds, phone, body, { lastInboundAt: now() });
    if (r.error) await logSendFailure(conversationId, channel.id, r.error);
    await log(body, r.messageId);
    return { id: r.messageId, error: r.error };
  };
  const numberedMenu = (body: string, opts: string[]) => sendFb(opts.length ? `${body}\n\n${opts.map((t, i) => `${i + 1}. ${t}`).join("\n")}` : body);
  // Long labels are truncated for display (not dropped to text); only >13 options
  // (Messenger's max) or an API rejection falls back to a numbered text menu.
  const chips = async (body: string, options: { id: string; title: string }[]): Promise<{ id?: string; error?: string }> => {
    if (options.length === 0) return sendFb(body);
    if (options.length > 13) return numberedMenu(body, options.map(o => o.title));
    const r = await sendFbQuickReplies(creds, phone, body, options.map(o => ({ title: clipTitle(o.title), payload: o.id })), { lastInboundAt: now() });
    if (!r.ok) return numberedMenu(body, options.map(o => o.title));   // fallback if rejected
    await log(`${body}\n[options: ${options.map(o => o.title).join(" | ")}]`, r.messageId);
    return { id: r.messageId };
  };
  return {
    kind: "messenger",
    async text(body) { return sendFb(body); },
    async buttons(body, buttons) { return chips(body, buttons); },
    async list(body, _bt, sections) { return chips(body, sections.flatMap(s => s.rows.map(r => ({ id: r.id, title: r.title })))); },
    async media(kind, url, caption) {
      // Messenger media is image/video/audio by URL with no caption field, and has
      // no "document" kind — send a document as a text link instead.
      if (kind === "document") return sendFb(caption ? `${caption}\n${url}` : url);
      const r = await sendFbMedia(creds, phone, kind, url, { lastInboundAt: now() });
      await log(`[${kind}] ${url}`, r.messageId);
      if (caption?.trim()) await sendFb(caption);
      return { id: r.messageId, error: r.error };
    },
    async product(body) { return sendFb(body); },
    async productCard(body, _imageUrl, buttonText, buttonUrl) { return sendFb(`${body}\n${buttonText}: ${buttonUrl}`); },
    // Messenger has no catalog/template messages — send the text so the flow still
    // says something instead of going silent (same as Instagram).
    async productList(header, body) { return sendFb([header, body].filter(s => s?.trim()).join("\n") || "Have a look:"); },
    async template(_templateName, _lang, bodyParams) { return bodyParams.length ? sendFb(bodyParams.join(" ")) : { id: "fb_noop" }; },
    async carouselTemplate(_templateName, _lang, bubbleParams) { return bubbleParams.length ? sendFb(bubbleParams.join(" ")) : { id: "fb_noop" }; },
    async waform(body, cta) { return sendFb(`${body}\n(${cta})`); },
  };
}

export interface SimOutput { kind: string; body: string; options?: string[] }
export function drySender(out: SimOutput[]): FlowSender {
  const ok = async () => ({ id: `sim_${out.length}` });
  return {
    kind: "dry",
    async text(body) { out.push({ kind: "text", body }); return ok(); },
    async buttons(body, buttons) { out.push({ kind: "buttons", body, options: buttons.map(b => b.title) }); return ok(); },
    async list(body, _bt, sections) { out.push({ kind: "list", body, options: sections.flatMap(s => s.rows.map(r => r.title)) }); return ok(); },
    async media(kind, url, caption) { out.push({ kind, body: caption ?? url }); return ok(); },
    async product(body, _c, productId) { out.push({ kind: "product", body: `${body} (product: ${productId})` }); return ok(); },
    async productCard(body, _imageUrl, buttonText, buttonUrl) { out.push({ kind: "product", body: `${body}\n🔘 [${buttonText || "View"}] → ${buttonUrl}` }); return ok(); },
    async productList(header, body, _c, sections) { out.push({ kind: "product_list", body: `🛍 ${[header, body].filter(s => s?.trim()).join(" — ")} (${sections.flatMap(s => s.productRetailerIds).length} catalog products, swipeable)` }); return ok(); },
    async template(templateName, _lang, bodyParams) { out.push({ kind: "template", body: `📄 Template “${templateName}”${bodyParams.length ? ` · ${bodyParams.join(", ")}` : ""}` }); return ok(); },
    async carouselTemplate(templateName, _lang, _bubbleParams, cards) { out.push({ kind: "carousel", body: `🎠 Carousel template “${templateName}” — ${cards.length} swipeable cards` }); return ok(); },
    async waform(body, cta, _formId) { out.push({ kind: "waform", body: `${body}\n📋 [${cta}] — opens the WhatsApp form; reply "[form] test" here to simulate a submission` }); return ok(); },
  };
}

// ── Engine ────────────────────────────────────────────────────────────────────
function nodeById(g: FlowGraph, id: string): FlowNode | undefined { return g.nodes.find(n => n.id === id); }
// Exported for unit tests — pure graph routing, no side effects.
export function nextNode(g: FlowGraph, from: string, handle?: string): FlowNode | undefined {
  const e = g.edges.find(x => x.source === from && (handle === undefined || (x.sourceHandle ?? "next") === handle || x.sourceHandle == null));
  return e ? nodeById(g, e.target) : undefined;
}

const str = (v: unknown) => (typeof v === "string" ? v : "");

type ListSection = { title: string; rows: { id: string; title: string; description?: string }[] };

// The builder stores flat `rows`; older graphs may carry full `sections`.
// Normalize to sections and enforce Meta's 10-row cap either way.
function listSections(d: Record<string, unknown>): ListSection[] {
  const fromSections = (d.sections as ListSection[]) ?? [];
  if (fromSections.length) {
    let budget = 10;
    return fromSections.map(s => {
      const rows = (s.rows ?? []).filter(r => r.title?.trim()).slice(0, Math.max(0, budget));
      budget -= rows.length;
      return { ...s, rows };
    }).filter(s => s.rows.length > 0);
  }
  const rows = ((d.rows as { id: string; title: string; description?: string }[]) ?? []).filter(r => r.title?.trim()).slice(0, 10);
  return rows.length ? [{ title: "", rows }] : [];
}

// ── Variable substitution ─────────────────────────────────────────────────────
// Flow text can reference the customer with {{...}}: {{name}}, {{phone}},
// {{email}}, or any collected attribute ({{city}}, {{course}}). Unknown tokens
// resolve to "" so a raw placeholder never leaks to the customer.
interface ContactVars { name?: string | null; phone?: string; email?: string | null; attributes?: Record<string, string> }
export function fillVars(text: string, c: ContactVars | null): string {
  if (!text || !c || !text.includes("{{")) return text;
  return text.replace(/\{\{\s*([\w.-]+)\s*\}\}/g, (_m, raw: string) => {
    const key = raw.trim().toLowerCase();
    if (key === "name" || key === "firstname" || key === "first_name") return (c.name || "").trim().split(/\s+/)[0] || "";
    if (key === "fullname" || key === "full_name") return (c.name || "").trim();
    if (key === "phone" || key === "mobile") return c.phone || "";
    if (key === "email") return (c.email || "").trim();
    const attrs = c.attributes ?? {};
    const hit = Object.keys(attrs).find(k => k.toLowerCase() === key);
    return hit ? String(attrs[hit] ?? "") : "";
  });
}
// Wrap a sender so every customer-facing TEXT/body/caption is variable-filled.
// Option/row TITLES are left literal — option-matching reads them from node data,
// so a filled title could break the tap resolution.
function withVars(send: FlowSender, c: ContactVars | null): FlowSender {
  if (!c) return send;
  const f = (s: string) => fillVars(s, c);
  return {
    kind: send.kind,   // keep the channel tag — platform degradations depend on it
    text: (b) => send.text(f(b)),
    buttons: (b, btns) => send.buttons(f(b), btns),
    list: (b, bt, sec) => send.list(f(b), bt, sec),
    media: (k, u, cap) => send.media(k, u, cap != null ? f(cap) : cap),
    product: (b, cat, p) => send.product(f(b), cat, p),
    productCard: (b, img, bt, bu) => send.productCard(f(b), img, f(bt), bu),
    productList: (h, b, cat, sec) => send.productList(f(h), f(b), cat, sec),
    template: (n, l, params, h) => send.template(n, l, params.map(f), h),
    carouselTemplate: (n, l, bp, cards) => send.carouselTemplate(n, l, bp.map(f), cards),
    waform: (b, cta, fid) => send.waform(f(b), f(cta), fid),
  };
}

// Validates an `ask` answer against the node's chosen rule. "city" uses a cheap
// Normalize a typed answer to a 10-digit Indian mobile, or null. "98765 43210",
// "098765 43210" and "+91 98765 43210" are all the same number; anything that
// doesn't reduce to 10 digits starting 6-9 is rejected so the bot re-asks.
/**
 * A number from outside India, written with its country code: "+1 415 555 0123",
 * "0044 7700 900123", "+971 50 123 4567". Returns the digits, or null.
 *
 * The flow's phone question only accepted Indian mobiles, so a lead abroad who
 * typed their own number correctly was told it was wrong and asked again, for
 * good. The "+" (or "00") is required: without it, "4155550123" cannot be told
 * apart from a mistyped Indian number.
 */
export function internationalMobile(text: string): string | null {
  const s = (text || "").trim();
  if (!/^(\+|00)/.test(s)) return null;
  let d = s.replace(/\D/g, "");
  if (s.startsWith("00")) d = d.slice(2);
  if (d.length < 10 || d.length > 15 || d.startsWith("0")) return null;
  if (d.startsWith("91")) return /^91[6-9]\d{9}$/.test(d) ? d : null;
  return d;
}

export function tenDigitMobile(text: string): string | null {
  let d = (text || "").replace(/\D/g, "");
  if (d.length === 11 && d.startsWith("0")) d = d.slice(1);
  if (d.length === 12 && d.startsWith("91")) d = d.slice(2);
  return d.length === 10 && /^[6-9]/.test(d) ? d : null;
}

// Default re-ask copy per validated type — the phone rule is strict, so the
// hint must say what "valid" means instead of a vague "doesn't look right".
export function retryHint(vtype: string): string {
  if (vtype === "phone") return "That doesn't look like a complete mobile number — please share your 10-digit number (e.g. 98765 43210).";
  if (vtype === "email") return "That doesn't look like an email address — could you re-check it? (e.g. name@example.com)";
  return "Hmm, that doesn't look right — could you share a valid answer?";
}

// AI check (best-effort). Everything else is a deterministic format check.
export async function validateInput(type: string, text: string): Promise<boolean> {
  const t = (text || "").trim();
  if (!t) return false;
  switch (type) {
    case "email": return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(t);
    // Strict form rule: exactly a 10-digit Indian mobile (6-9 start), while
    // tolerating the two ways people type the same number — 0-prefixed and
    // 91-prefixed. Always a subset of the CRM-landing gates (10..15 digits),
    // so everything accepted here actually lands; the old >=7 check thanked
    // the visitor then silently dropped the lead (web-chat tester, 2026-07-17).
    case "phone": return tenDigitMobile(t) !== null || internationalMobile(t) !== null;
    case "number": return /^[\d\s,.\-+]+$/.test(t) && /\d/.test(t);
    case "city": return await looksLikeCity(t);
    default: return true;
  }
}

// A reply to an `ask` step that reads like a question or greeting rather than an
// attempt to answer the field. When the user is clearly talking to us (not
// botching the field), we bail out of the flow and let the AI take over instead
// of nagging — a visitor typing "how are you" must never be stuck on "that's not
// a valid email". Only consulted when the answer already FAILED validation.
export function looksConversational(text: string): boolean {
  if ((text || "").includes("?")) return true;
  const s = norm(text);
  if (!s) return false;
  return /^(hi|hii+|hey+|hello+|yo|hola|namaste|thanks|thank you|thx|ok|okay|cool|great|good (morning|afternoon|evening)|sup)\b/.test(s)
    || /^(how|what|whats|why|who|whom|whose|when|where|which|can|could|would|will|shall|should|do|does|did|is|are|am|may|might|tell me|explain|help|i (want|need|have|am)|please|you there|u there)\b/.test(s);
}

// A rough "does this read like a person's name" gate for name-attribute answers
// (ask nodes and chat-form fields). Names are short; a long or clearly
// conversational reply means the person is talking about something else
// entirely (an unrelated inquiry, a refusal, small talk) — not answering
// "what's your name?" — and must not be stored as if it were one.
export function looksLikeName(text: string): boolean {
  const t = (text || "").trim();
  if (!t || t.length > 60 || looksConversational(t)) return false;
  if (t.split(/\s+/).length > 5) return false;   // names are short
  if (/\d{3,}/.test(t)) return false;            // digit runs are phones/ids
  // Inquiry vocabulary is a message, not a name — "Want to know about courses"
  // was stored as a lead's name (web-chat, 2026-07-17).
  return !/\b(want|know|about|courses?|info|information|details?|price|fees?|interested|enquiry|inquiry|query|admission|programs?|classes|demo|brochure|callback|help)\b/i.test(t);
}

// ── WhatsApp-form fallback for chat-only channels ─────────────────────────────
// A native WhatsApp form can't open on Instagram / Messenger / web chat. Instead
// of dead-ending the flow there (the old behavior sent "body (CTA)" and then
// waited forever for a submission that can only come from WhatsApp), the form's
// fields are collected as a chat Q&A: one question per message, answers saved to
// the SAME contact attributes a real form submission would write.
export interface ChatFormField { n: string; l: string; t: string; o: string[] }

// The question bubble for one field. Options render as a numbered menu the user
// answers by number or by typing the option. Exported for unit tests — pure.
export function chatFieldPrompt(f: ChatFormField): string {
  if (f.o.length) return `${f.l}\n${f.o.map((t, i) => `${i + 1}. ${t}`).join("\n")}`;
  if (f.t === "optin") return `${f.l} (yes/no)`;
  return /[?:]\s*$/.test(f.l) ? f.l : `${f.l}?`;
}

// Sends nodes starting at `node` until the flow waits for input or ends.
// `menuNodeId`: the interactive node this run branched from — when the branch
// dead-ends (no outgoing edge, no explicit End node), the session returns
// there so the user can still pick the other menu options.
// Returns true if the conversation is now (or was) inside the flow.
async function runFrom(flow: Flow, node: FlowNode | undefined, convKey: string, phone: string, baseSend: FlowSender, isReal: boolean, menuNodeId?: string | null): Promise<boolean> {
  const g = flow.graph;
  let steps = 0;
  let cur = node;
  // Track whether this run actually emitted anything to the user. A run that
  // walks into a dead-ended branch (e.g. an unconnected condition/ask edge, or an
  // answered ask whose outgoing edge is missing) without sending must report "not
  // handled" so the channel falls through to the AI — otherwise IG/Messenger,
  // which have no AI fallback once a flow is "handled", strand the user in total
  // silence. Wrapping the sender covers every node's send sites in one place.
  let sent = false;
  const send: FlowSender = new Proxy(baseSend, {
    get(target, prop, recv) {
      const v = Reflect.get(target, prop, recv);
      if (typeof v !== "function") return v;
      return (...a: unknown[]) => { sent = true; return (v as (...x: unknown[]) => unknown).apply(target, a); };
    },
  }) as FlowSender;
  while (cur && steps++ < MAX_STEPS) {
    const d = cur.data ?? {};
    switch (cur.type) {
      case "start":
        cur = nextNode(g, cur.id); continue;
      case "message": {
        await send.text(str(d.text) || "…");
        cur = nextNode(g, cur.id); continue;
      }
      case "sequence": {
        // Multi-send: several texts/media fire back-to-back, no trigger between them.
        const parts = ((d.parts as { kind?: string; text?: string; url?: string; caption?: string }[]) ?? []).slice(0, 10);
        for (const p of parts) {
          const kind = p.kind || "text";
          if (kind === "text") { if (p.text?.trim()) await send.text(p.text); }
          else if (p.url?.trim()) await send.media(kind as "image" | "video" | "document", p.url, p.caption?.trim() || undefined);
        }
        cur = nextNode(g, cur.id); continue;
      }
      case "media": {
        const kind = (str(d.kind) || "image") as "image" | "video" | "document";
        if (str(d.url)) await send.media(kind, str(d.url), str(d.caption) || undefined);
        cur = nextNode(g, cur.id); continue;
      }
      case "product": {
        if (str(d.cardStyle) === "custom") {
          // Custom card: live-look up the catalog product so its image + button
          // (edited in the Catalog tab) are always current. Needs a button link.
          const prod = str(d.localProductId) ? await getProduct(str(d.localProductId)) : null;
          if (prod?.buttonUrl) {
            const price = `${prod.currency} ${(prod.priceCents / 100).toFixed(2)}`;
            const body = str(d.text) || [prod.name, price, prod.description].filter(Boolean).join("\n");
            await send.productCard(body, prod.imageUrl, prod.buttonText || "View", prod.buttonUrl);
          }
        } else if (str(d.catalogId) && str(d.productId)) {
          const res = await send.product(str(d.text) || "Check this out:", str(d.catalogId), str(d.productId));
          // Cross-WABA: a commerce catalog belongs to one WABA, so a number on a
          // different WABA can't show the native product card. Send the node's
          // caption as plain text so it isn't silent (for a real cross-WABA product
          // card, use the custom-card style, or connect the catalog to this WABA).
          if (res.error && send.kind === "whatsapp" && str(d.text)) await send.text(str(d.text));
          else if (res.error && send.kind === "whatsapp") console.warn(`[flow] product ${str(d.productId)} send failed (${res.error}) — no caption to fall back to`);
        }
        cur = nextNode(g, cur.id); continue;
      }
      case "template": {
        // Send an approved WhatsApp template (header image + {{n}} body params).
        const name = str(d.templateName).trim();
        if (name) {
          // A CAROUSEL template must be sent with per-card media — the standard
          // template send is rejected by Meta (silent failure). When the node
          // carries cards (it detected a carousel template), route accordingly.
          const cards = (((d.cards as { mediaUrl?: string; kind?: string; bodyParams?: string }[]) ?? [])
            .map(c => ({
              mediaUrl: str(c.mediaUrl).trim(),
              kind: (c.kind === "video" ? "video" : "image") as "image" | "video",
              bodyParams: str(c.bodyParams).split(",").map(s => s.trim()).filter(Boolean),
            }))
            .filter(c => c.mediaUrl));
          const lang = str(d.lang) || "en_US";
          const header = str(d.headerImageUrl).trim();
          if (cards.length >= 2) {
            const bubbleParams = str(d.bubbleParams).split(",").map(s => s.trim()).filter(Boolean);
            const res = await send.carouselTemplate(name, lang, bubbleParams, cards);
            if (res.error && send.kind === "whatsapp") await templateFallbackSend(send, name, lang, bubbleParams, cards[0]?.mediaUrl);
          } else {
            const params = ((d.bodyParams as string[]) ?? []).map(s => (s ?? "").trim());
            const res = await send.template(name, lang, params, header || undefined);
            if (res.error && send.kind === "whatsapp") await templateFallbackSend(send, name, lang, params, header || undefined);
          }
        }
        cur = nextNode(g, cur.id); continue;
      }
      case "productlist": {
        // Catalog product carousel: several products from one catalog, swipeable.
        const catalogId = str(d.catalogId).trim();
        const ids = str(d.products).split(/[\n,]/).map(s => s.trim()).filter(Boolean);
        if (catalogId && ids.length) {
          const header = (str(d.header) || "Our products").slice(0, 60);
          const res = await send.productList(header, str(d.text) || "Browse and tap to view:", catalogId, [{ title: header.slice(0, 24), productRetailerIds: ids }]);
          // Cross-WABA: the catalog isn't on this number's WABA. Send the header +
          // caption as plain text so the message isn't silently dropped.
          if (res.error && send.kind === "whatsapp") {
            const parts = [str(d.header).trim(), str(d.text).trim()].filter(Boolean);
            if (parts.length) await send.text(parts.join("\n"));
            else console.warn(`[flow] product list send failed (${res.error}) — nothing to fall back to`);
          }
        }
        cur = nextNode(g, cur.id); continue;
      }
      case "carouseltpl": {
        // Approved CAROUSEL template — 2–10 swipeable marketing cards. Each card's
        // media is supplied here (Meta requires it at send time).
        const name = str(d.templateName).trim();
        const cards = (((d.cards as { mediaUrl?: string; kind?: string; bodyParams?: string }[]) ?? [])
          .map(c => ({
            mediaUrl: str(c.mediaUrl).trim(),
            kind: (c.kind === "video" ? "video" : "image") as "image" | "video",
            bodyParams: str(c.bodyParams).split(",").map(s => s.trim()).filter(Boolean),
          }))
          .filter(c => c.mediaUrl));
        if (name && cards.length >= 2) {
          const lang = str(d.lang) || "en_US";
          const bubbleParams = str(d.bubbleParams).split(",").map(s => s.trim()).filter(Boolean);
          const res = await send.carouselTemplate(name, lang, bubbleParams, cards);
          if (res.error && send.kind === "whatsapp") await templateFallbackSend(send, name, lang, bubbleParams, cards[0]?.mediaUrl);
        }
        cur = nextNode(g, cur.id); continue;
      }
      case "buttons": {
        const buttons = ((d.buttons as { id: string; title: string }[]) ?? []).filter(b => b.title?.trim()).slice(0, 3);
        if (buttons.length === 0) { cur = nextNode(g, cur.id); continue; }
        await send.buttons(str(d.text) || "Choose an option:", buttons);
        await saveSession(convKey, flow.id, cur.id, menuNodeId ? { menu: menuNodeId } : {});
        return true;
      }
      case "list": {
        const sections = listSections(d);
        if (sections.length === 0) { cur = nextNode(g, cur.id); continue; }
        await send.list(str(d.text) || "Pick one:", str(d.buttonText) || "Options", sections);
        await saveSession(convKey, flow.id, cur.id, menuNodeId ? { menu: menuNodeId } : {});
        return true;
      }
      case "ask": {
        await send.text(str(d.question) || "Please type your answer:");
        await saveSession(convKey, flow.id, cur.id, menuNodeId ? { menu: menuNodeId } : {});
        return true;
      }
      case "waform": {
        // Native WhatsApp form — waits until the submission webhook arrives
        // (the answers are saved to contact attributes by the webhook).
        if (!str(d.formId)) { cur = nextNode(g, cur.id); continue; }
        // IG / Messenger / web chat can't open a WhatsApp form — collect the same
        // fields as a chat Q&A instead (one question per message; see the wf
        // resume branch in handleFlowMessage). If the form definition can't be
        // read, skip the node so the rest of the flow still runs.
        if (send.kind && send.kind !== "whatsapp" && send.kind !== "dry") {
          const def = await getWaFormDef(str(d.formId)).catch(() => null);
          const fields: ChatFormField[] = (def?.fields ?? [])
            .filter(f => f.label.trim())
            .map((f, i) => ({ n: fieldSlug(f.label, i), l: f.label.trim(), t: f.type, o: (f.options ?? []).filter(o => o.trim()).slice(0, 20) }));
          if (!fields.length) {
            console.warn(`[flow] waform ${str(d.formId)} unreadable on ${send.kind} — skipping the form node (${def?.error ?? "no fields"})`);
            cur = nextNode(g, cur.id); continue;
          }
          const intro = str(d.text) ? `${str(d.text)}\n\n` : "";
          await send.text(intro + chatFieldPrompt(fields[0]));
          if (isReal) await recordFormSent(convKey, phone, str(d.formId)).catch(() => undefined);
          await saveSession(convKey, flow.id, cur.id, { ...(menuNodeId ? { menu: menuNodeId } : {}), wf: { fields, i: 0, a: {} } });
          return true;
        }
        const formRes = await send.waform(str(d.text) || "Please fill this quick form:", str(d.cta) || "Open form", str(d.formId));
        // A WhatsApp Form (Flow) is a WABA-scoped Meta asset. If this number lives
        // on a DIFFERENT WABA than the form (e.g. numbers shared in via partner
        // access), Meta rejects the send — so instead of dying silently and
        // leaving the customer with nothing, fall back to collecting the same
        // fields as a chat Q&A, exactly like IG/Messenger/web do above. The form
        // definition is read with the default creds, so its fields are available
        // even from a number that isn't on the form's own WABA.
        if (formRes.error) {
          console.warn(`[flow] waform ${str(d.formId)} native send failed on whatsapp (${formRes.error}) — falling back to chat Q&A`);
          const def = await getWaFormDef(str(d.formId)).catch(() => null);
          const fields: ChatFormField[] = (def?.fields ?? [])
            .filter(f => f.label.trim())
            .map((f, i) => ({ n: fieldSlug(f.label, i), l: f.label.trim(), t: f.type, o: (f.options ?? []).filter(o => o.trim()).slice(0, 20) }));
          if (fields.length) {
            const intro = str(d.text) ? `${str(d.text)}\n\n` : "";
            await send.text(intro + chatFieldPrompt(fields[0]));
            if (isReal) await recordFormSent(convKey, phone, str(d.formId)).catch(() => undefined);
            await saveSession(convKey, flow.id, cur.id, { ...(menuNodeId ? { menu: menuNodeId } : {}), wf: { fields, i: 0, a: {} } });
            return true;
          }
          cur = nextNode(g, cur.id); continue;   // couldn't read fields either → skip the node so the rest runs
        }
        if (isReal) await recordFormSent(convKey, phone, str(d.formId)).catch(() => undefined);
        await saveSession(convKey, flow.id, cur.id, menuNodeId ? { menu: menuNodeId } : {});
        return true;
      }
      case "book": {
        // Book a slot on the business's Google Calendar (src/lib/booking.ts):
        // free days → free times → booked. Waits for the customer's taps.
        const step = await startBooking(send, d);
        if (step.kind === "waiting") {
          await saveSession(convKey, flow.id, cur.id, { ...(menuNodeId ? { menu: menuNodeId } : {}), book: step.state });
          return true;
        }
        if (step.kind === "none") console.warn(`[flow] book ${cur.id}: nothing to offer (${step.reason})`);
        await send.text(bookTexts(d).noneText);
        const onNone = nextNode(g, cur.id, "none");
        if (!onNone) {
          // Nothing to book and nowhere to go: a person picks it up, as the
          // no-times text promised.
          if (isReal) await setConversationStatus(convKey, "escalated").catch(() => undefined);
          await endSession(convKey);
          return true;
        }
        cur = onNone; continue;
      }
      case "agent": {
        // Pin this conversation to a specific AI Hub agent for all future AI replies.
        if (isReal && str(d.agentId)) await setConversationAgent(convKey, str(d.agentId)).catch(() => undefined);
        cur = nextNode(g, cur.id); continue;
      }
      case "condition": {
        let match = false;
        if (isReal && str(d.attribute)) {
          const contact = await getContactByPhone(phone).catch(() => null);
          const val = norm(String(contact?.attributes?.[str(d.attribute)] ?? ""));
          const want = norm(str(d.value));
          match = str(d.op) === "contains" ? (want !== "" && val.includes(want)) : val === want;
        }
        cur = nextNode(g, cur.id, match ? "yes" : "no"); continue;
      }
      case "hours": {
        // Business-hours branch (IST). Route 'open' inside the window, 'closed' outside.
        const start = Number(d.start ?? 10), end = Number(d.end ?? 19);
        const istHour = new Date(Date.now() + 5.5 * 3600_000).getUTCHours();
        const open = start < end ? istHour >= start && istHour < end : istHour >= start || istHour < end;
        cur = nextNode(g, cur.id, open ? "open" : "closed"); continue;
      }
      case "tag": {
        if (isReal && str(d.tag)) await addContactTag(phone, str(d.tag)).catch(() => undefined);
        cur = nextNode(g, cur.id); continue;
      }
      case "webhook": {
        // Notify an external system (CRM, sheet, Zapier…) — fire-and-forget.
        const url = str(d.url);
        if (isReal && /^https?:\/\//.test(url)) {
          const contact = await getContactByPhone(phone).catch(() => null);
          // SSRF guard (safeFetch) — tenant-supplied URL must resolve to a public host.
          void safeFetch(url, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              event: "flow_webhook", flow: flow.name, flowId: flow.id, node: cur.id,
              phone, name: contact?.name ?? "", tags: contact?.tags ?? [], attributes: contact?.attributes ?? {},
              at: new Date().toISOString(),
            }),
            signal: AbortSignal.timeout(5000),
          }).catch(() => undefined);
        }
        cur = nextNode(g, cur.id); continue;
      }
      case "handoff": {
        if (str(d.text)) await send.text(str(d.text));
        // Flag the chat for a human, but DON'T turn the bot off — it keeps
        // answering follow-ups until a human actually replies from the inbox
        // (that's what pauses the bot). The AI/system never disables itself.
        if (isReal) await setConversationStatus(convKey, "escalated").catch(() => undefined);
        await endSession(convKey);
        return true;
      }
      case "end":
      default:
        await endSession(convKey);
        return true;
    }
  }
  // Dead end (branch with no continuation) — go back to the menu we came from
  // so the remaining options keep working; only an End node closes the flow.
  if (menuNodeId) { await saveSession(convKey, flow.id, menuNodeId, {}); return true; }
  await endSession(convKey);
  // Nothing more to send and no menu to fall back to: report whether this run
  // emitted anything. If it sent (a flow that simply ended without an End node)
  // it's handled; if it sent nothing (a dead-ended branch) return false so the
  // channel's AI answers instead of leaving the user with silence.
  return sent;
}

// Squashed comparable form for typed menu picks: lowercase, "&" → "and", every
// non-alphanumeric dropped — so "Data Science and gen ai" equals "Data Science
// & GenAI" even though spacing/punctuation differ.
const squash = (s: string) => (s || "").toLowerCase().replace(/&/g, " and ").replace(/[^a-z0-9]/g, "");

// Resolve typed text to exactly ONE of `titles` by squash-equality or
// containment. Ambiguous (2+ hits) or too-short input returns null so the AI
// answers instead of guessing. Exported for unit tests — pure.
export function looseIndex(titles: string[], text: string): number | null {
  const tq = squash(text);
  if (tq.length < 4) return null;
  const hits: number[] = [];
  titles.forEach((title, i) => {
    const oq = squash(title);
    if (oq && (oq === tq || (oq.length >= 4 && (tq.includes(oq) || oq.includes(tq))))) hits.push(i);
  });
  return hits.length === 1 ? hits[0] : null;
}

// Match an inbound reply against the interactive node the session is waiting on.
// Exported for unit tests — pure.
export function matchOption(node: FlowNode, text: string): string | null {
  const t = norm(text);
  if (!t) return null;
  const opts: { id: string; title: string }[] =
    node.type === "buttons" ? ((node.data.buttons as { id: string; title: string }[]) ?? [])
    : node.type === "list" ? listSections(node.data).flatMap(s => s.rows)
    : [];
  // Exact title or id match (covers button taps and IG quick-reply taps).
  for (const o of opts) if (norm(o.title) === t || norm(o.id) === t) return o.id;
  // Numeric selection — IG (and any text-menu) users reply "1"/"2"/… to pick the
  // option by its listed position. Without this, typing a number never advanced.
  if (/^\d{1,2}$/.test(t)) {
    const n = parseInt(t, 10);
    if (n >= 1 && n <= opts.length) return opts[n - 1].id;
  }
  // Typed approximations — web/IG visitors TYPE the choice rather than tapping
  // ("Data Science and gen ai" for "Data Science & GenAI"). Accept only an
  // unambiguous squash-match; anything fuzzy-ambiguous falls through to the AI.
  const li = looseIndex(opts.map(o => o.title), text);
  if (li !== null) return opts[li].id;
  return null;
}

// The human-readable label of a menu option, for intent checks (e.g. agent).
// Exported for unit tests — pure.
export function optionLabel(node: FlowNode, optionId: string): string {
  if (node.type === "buttons") return ((node.data.buttons as { id: string; title: string }[]) ?? []).find(b => b.id === optionId)?.title ?? "";
  if (node.type === "list") return listSections(node.data).flatMap(s => s.rows).find(r => r.id === optionId)?.title ?? "";
  return "";
}

// Main entry — called from the webhook for every inbound message (and from the
// simulator). Returns true when the flow consumed the message.
// Find an active flow on this platform whose exact trigger keyword matches the
// text, and start it. Returns true/false when a flow matched (consumed or not),
// or null when no keyword matched. Used both for the no-session case and to let
// a trigger keyword restart a flow even while a session is open.
async function triggerByKeyword(
  text: string, convKey: string, phone: string, send: FlowSender, isReal: boolean,
  opts: { onlyFlowId?: string; allowInactive?: boolean; channel?: Channel },
): Promise<boolean | null> {
  // Testing one specific flow (simulator): use it as-is. The simulator passes no
  // channel, so filtering by platform/channel here would wrongly exclude
  // Instagram flows — only apply those filters when routing real inbound traffic.
  let flows: Flow[];
  if (opts.onlyFlowId) {
    const f = await getFlow(opts.onlyFlowId);
    flows = f && (opts.allowInactive || f.active) ? [f] : [];
  } else {
    const platform = opts.channel?.kind ?? "whatsapp";
    flows = (await listFlows()).filter(f => f.active)
      .filter(f => flowRunsOn(f.platform ?? "whatsapp", platform))
      .filter(f => flowAllowsChannel(f, opts.channel));
  }
  const t = norm(text);
  for (const flow of flows) {
    if (!flow.triggerKeywords.some(k => norm(k) === t)) continue;
    // Scope this chat's AI knowledge to the flow's primary tag (null clears it).
    if (isReal) await setConversationKbTag(convKey, flow.primaryKbTag).catch(() => undefined);
    const start = flow.graph.nodes.find(n => n.type === "start");
    const consumed = await runFrom(flow, start ? nextNode(flow.graph, start.id) : undefined, convKey, phone, send, isReal);
    if (isReal && consumed) await claimReply(convKey).catch(() => undefined);
    return consumed;
  }
  return null;
}

// A message the web-chat widget renders: text bubble + optional tappable quick-
// reply chips (from a flow's buttons/list) or an inline image/video. The flow runs
// synchronously inside the POST, so the route collects these and returns them
// inline; they're also persisted so a reload / the poll still shows the text.
export interface WebchatOut { id?: string; at?: string; body: string; options?: string[]; mediaUrl?: string; mediaType?: string; from: "bot" }

// Web-chat sender — mirrors igSender, but instead of a platform API it appends bot
// messages to the conversation AND pushes them into `out` for the route to return
// inline. Menu options become quick-reply chips; the persisted body also lists them
// as text so the inbox / a reloaded widget still shows the choices.
function webchatSender(conversationId: string, out: WebchatOut[], onSent?: (body: string) => void): FlowSender {
  const push = async (cleanBody: string, options?: { id: string; title: string }[], mediaUrl?: string, mediaType?: string): Promise<{ id?: string; error?: string }> => {
    const persist = options && options.length ? cleanBody + "\n" + options.map(o => "• " + o.title).join("\n") : cleanBody;
    const saved = await appendConvMessage({ conversationId, role: "assistant", body: (persist || mediaUrl || "").slice(0, 4000), source: "bot", mediaUrl: mediaUrl ?? null, mediaType: mediaType ?? null }).catch(() => null);
    await touchOutbound(conversationId, (persist || mediaUrl || "").slice(0, 200)).catch(() => undefined);
    out.push({ id: saved?.id, at: saved?.createdAt, body: cleanBody, options: options?.map(o => o.title), mediaUrl, mediaType, from: "bot" });
    // The CRM log too (webchatcrm.ts): the route sends these in order after the reply.
    onSent?.(persist || mediaUrl || "");
    return { id: saved?.id ?? "wc" };
  };
  return {
    kind: "webchat",
    async text(body) { return push(body); },
    async buttons(body, buttons) { return push(body, buttons); },
    async list(body, _bt, sections) { return push(body, sections.flatMap(s => s.rows.map(r => ({ id: r.id, title: r.title })))); },
    // All kinds carry mediaUrl/mediaType through — the widget renders images
    // inline, video/audio players, and documents as a tappable file card.
    async media(kind, url, caption) { return push(caption ?? "", undefined, url, kind); },
    async product(body) { return push(body); },
    async productCard(body, _img, buttonText, buttonUrl) { return push(body + "\n" + buttonText + ": " + buttonUrl); },
    async productList(header, body) { return push([header, body].filter(s => s && s.trim()).join("\n") || "Have a look:"); },
    async template(_n, _l, bodyParams) { return bodyParams.length ? push(bodyParams.join(" ")) : { id: "wc_noop" }; },
    async carouselTemplate(_n, _l, bubbleParams) { return bubbleParams.length ? push(bubbleParams.join(" ")) : { id: "wc_noop" }; },
    async waform(body, cta) { return push(body + "\n(" + cta + ")"); },
  };
}

/**
 * How long an escalation keeps the bot quiet.
 *
 * Long enough that a counsellor picking the chat up today is never talked
 * over; short enough that a lead returning next week is not met with silence
 * by a queue nobody worked. 48 hours spans a weekend, which is the gap that
 * produced the real case this exists for.
 *
 * Measured only from the last OUTBOUND, so the clock starts when we last
 * said something — not when the lead last wrote.
 */
export const ESCALATION_HOLD_MS = 48 * 60 * 60_000;

export async function handleFlowMessage(
  convKey: string,
  phone: string,
  text: string,
  opts: { sender?: FlowSender; collector?: WebchatOut[]; onlyFlowId?: string; allowInactive?: boolean; channel?: Channel; adFlowId?: string; onBotMessage?: (body: string) => void } = {},
): Promise<boolean> {
  const baseSend = opts.sender ?? (opts.channel?.kind === "instagram"
    ? igSender(convKey, phone, opts.channel)
    : opts.channel?.kind === "messenger"
    ? fbSender(convKey, phone, opts.channel)
    : opts.channel?.kind === "webchat"
    ? webchatSender(convKey, opts.collector ?? [], opts.onBotMessage)
    : realSender(convKey, phone, opts.channel));
  const isReal = !opts.sender;
  // Load the contact once so flow text can resolve {{name}}/{{city}}/{{course}}…
  // (kept up to date in-run as ask answers / menu picks are captured below).
  const contact = await getContactByPhone(phone).catch(() => null);
  const send = withVars(baseSend, contact);

  // 1. Continue an in-progress session.
  const session = await getSession(convKey);
  if (session) {
    const flow = await getFlow(session.flowId);
    if (!flow) { await endSession(convKey); return false; }
    const waiting = nodeById(flow.graph, session.currentNode);
    if (!waiting) { await endSession(convKey); return false; }

    // Menu rewind: while waiting anywhere, tapping an option of the menu this
    // branch came from re-runs that branch (users tap old buttons constantly).
    const rewind = async (): Promise<boolean | null> => {
      const menuId = str(session.state?.menu);
      const menuNode = menuId ? nodeById(flow.graph, menuId) : undefined;
      if (!menuNode) return null;
      const opt = matchOption(menuNode, text);
      if (!opt) return null;
      const consumed = await runFrom(flow, nextNode(flow.graph, menuNode.id, opt), convKey, phone, send, isReal, menuNode.id);
      if (isReal && consumed) await claimReply(convKey).catch(() => undefined);
      return consumed;
    };

    // Off-script nudge: the person typed something the waiting step (a menu OR
    // an open WhatsApp form) can't use. When the AI isn't going to take the
    // message — switched off, or the text isn't really a question — reply with
    // a rotating Settings variation and KEEP the session waiting, instead of
    // the silence an AI-off setup used to get. Returns true when a nudge OR
    // the cap hand-off (below) was sent.
    const nudgeBack = async (): Promise<boolean> => {
      const aiOn = process.env.LLM_BOT_ENABLED !== "false" && (await isAiEnabled().catch(() => true));
      if (aiOn && looksConversational(text)) return false;   // the AI answers real questions
      const nudge = await getFlowNudge().catch(() => null);
      if (!nudge?.enabled || !nudge.variations.length) return false;
      const nudges = Number(session.state?.nudges ?? 0);
      if (nudges >= 3) {
        // Three nudges with no resolution — repeating a 4th, 5th, 6th… time reads
        // as a bot stuck in a loop (the exact complaint: the same 2-3 variations
        // cycling forever with the person's actual question never answered).
        // Hand off to a human instead: one final message, escalate so it surfaces
        // in Live Chat, and end the session so the NEXT message (from either
        // side) starts clean rather than re-entering this same dead end.
        // Send always (matching the regular nudge below — visible in the flow
        // builder's simulator too); only the DB side-effects need a real convo.
        await send.text("Connecting you with our team — someone will reply here shortly. 🙌");
        if (isReal) {
          await setConversationStatus(convKey, "escalated").catch(() => undefined);
          await claimReply(convKey).catch(() => undefined);
        }
        await endSession(convKey);
        return true;
      }
      await send.text(nudge.variations[nudges % nudge.variations.length]);
      await saveSession(convKey, flow.id, waiting.id, { ...(session.state ?? {}), nudges: nudges + 1 });
      if (isReal) await claimReply(convKey).catch(() => undefined);
      return true;
    };

    if (waiting.type === "ask") {
      // An old menu tap takes priority over treating it as the answer.
      const rewound = await rewind();
      if (rewound !== null) return rewound;
      // Validate the answer if the node requires it.
      const vtype = str(waiting.data.validate);
      const tries = Number((session.state as Record<string, unknown>)?.tries ?? 0);
      const attr = str(waiting.data.attribute);
      const isNameAttr = /name/i.test(attr) && !/company|business|brand/i.test(attr);
      const typeInvalid = Boolean(vtype) && vtype !== "none" && !(await validateInput(vtype, text));
      const nameInvalid = isNameAttr && !looksLikeName(text);
      if (typeInvalid || nameInvalid) {
        // The reply isn't a valid answer. If the user is clearly asking/chatting
        // rather than botching the field, or they've already missed twice, stop
        // nagging — end the flow and let the AI handle the conversation (don't
        // store the junk value, don't loop on "that's not a valid email").
        if (looksConversational(text) || tries >= 2) { await endSession(convKey); return false; }
        if (isReal) {
          await send.text(str(waiting.data.retryText) || retryHint(vtype));
          await saveSession(convKey, flow.id, waiting.id, { ...(session.state ?? {}), tries: tries + 1 });
          await claimReply(convKey).catch(() => undefined);
        }
        return true;   // still waiting on this ask node
      }
      if (isReal && attr) {
        await setContactAttributes(phone, { [attr]: text.slice(0, 200) }).catch(() => undefined);
        if (contact) contact.attributes = { ...(contact.attributes ?? {}), [attr]: text.slice(0, 200) };  // live for {{attr}} this run
        // Land identity on the conversation too: a name answer replaces the
        // "Website visitor" placeholder; a phone answer becomes the CRM match key.
        if (/name/i.test(attr) && !/company|business|brand/i.test(attr)) {
          await setConversationName(phone, text.trim().slice(0, 120)).catch(() => undefined);
          // Re-land: if their number is already captured (or IS the WhatsApp
          // key), the freshly-learned name fills the contact too.
          await landCapturedLead(phone, (send.kind ?? "whatsapp") === "whatsapp" ? phone : null, channelTag(send.kind));
          // Push the captured name onto the CRM lead (real phone only) — it used
          // to stay in our contact and never reach LeadSquared, so leads showed
          // "No Name". Backfill-only (never overwrites a curated name).
          if (phone.replace(/\D/g, "").length >= 10) void syncLeadProfile({ phone, name: text.trim().slice(0, 120) });
        }
        if (/phone|mobile|whats?app/i.test(attr)) {
          const d = text.replace(/\D/g, "");
          if (d.length >= 10 && d.length <= 15) {
            await setConversationLeadPhone(convKey, d).catch(() => undefined);
            await landCapturedLead(phone, d, channelTag(send.kind));   // into Contacts / merge a returning lead
          }
        }
        // Mirror a CRM-relevant capture (email / city) onto the LSQ lead. Without
        // this, the flow-collected email never reached the CRM (it only lived in
        // our contact + the activity timeline). Guarded to real phone numbers, so
        // web-chat/IG synthetic conversation ids never create junk leads.
        if (/email|city/i.test(attr) && phone.replace(/\D/g, "").length >= 10) {
          const a = contact?.attributes ?? {};
          const pick = (re: RegExp) => { for (const [k, v] of Object.entries(a)) if (re.test(k) && String(v).trim()) return String(v).trim(); return undefined; };
          void syncLeadProfile({ phone, email: pick(/email/i), city: pick(/city/i), name: contact?.name ?? undefined });
        }
      }
      const consumed = await runFrom(flow, nextNode(flow.graph, waiting.id), convKey, phone, send, isReal);
      if (isReal && consumed) await claimReply(convKey).catch(() => undefined);
      return consumed;
    }

    if (waiting.type === "waform") {
      // Chat-native collection in progress (IG/Messenger/web chat — the native
      // form can't open there, so fields are asked one message at a time).
      const wf = session.state?.wf as { fields: ChatFormField[]; i: number; a: Record<string, string> } | undefined;
      if (wf && Array.isArray(wf.fields) && wf.fields[wf.i]) {
        const rewound = await rewind();
        if (rewound !== null) return rewound;
        const f = wf.fields[wf.i];
        // Land whatever identity we can infer from the fields answered SO FAR
        // onto the conversation, a real contact, and LeadSquared. Shared by a
        // genuine completion (below) AND an early exit (also below) — a name
        // typed on field 1 must not be silently lost just because the person
        // later bails on field 2 ("i am not providing you phone number" reads
        // as chit-chat to looksConversational and used to end the whole
        // session, taking the already-answered name down with it).
        const landIdentity = async (ans: Record<string, string>): Promise<void> => {
          const pick = (re: RegExp) => { for (const [k, v] of Object.entries(ans)) if (re.test(k) && String(v).trim()) return String(v).trim(); return undefined; };
          const nameKey = Object.keys(ans).find(k => /name/i.test(k) && !/company|business|brand/i.test(k) && String(ans[k]).trim());
          const name = nameKey ? String(ans[nameKey]).trim().slice(0, 120) : undefined;
          const email = pick(/email/i);
          const city = pick(/city/i);
          const phoneDigits = (pick(/phone|mobile|whats?app|contact/i) ?? "").replace(/\D/g, "");
          const phoneAns = phoneDigits.length >= 10 && phoneDigits.length <= 15 ? phoneDigits : undefined;
          if (name) await setConversationName(phone, name).catch(() => undefined);
          if (phoneAns) await setConversationLeadPhone(convKey, phoneAns).catch(() => undefined);
          const realPhone = phoneAns ?? ((send.kind ?? "whatsapp") === "whatsapp" && phone.replace(/\D/g, "").length >= 10 ? phone.replace(/\D/g, "") : undefined);
          if (realPhone) {
            await upsertContacts([{ phone: realPhone, name, email, tags: ["chat-form", channelTag(send.kind)] }], "chat_form").catch(() => undefined);
            await updateContactProfile(realPhone, { ...(name ? { name } : {}), ...(email ? { email } : {}) }).catch(() => undefined);
            await setContactAttributes(realPhone, ans).catch(() => undefined);
            void syncLeadProfile({ phone: realPhone, email, city, name });
          }
        };
        // Resolve option menus by number or typed label; validate typed fields
        // exactly like an ask node (2 retries, conversational bail-out to the AI).
        let answer = text.trim().slice(0, 200);
        if (f.o.length) {
          const t = norm(text);
          const n = /^\d{1,2}$/.test(t) ? parseInt(t, 10) : 0;
          if (n >= 1 && n <= f.o.length) answer = f.o[n - 1];
          else {
            const li = looseIndex(f.o, text);   // typed approximations too
            answer = f.o.find(o => norm(o) === t) ?? (li !== null ? f.o[li] : answer);
          }
        } else if (
          (["email", "phone", "number"].includes(f.t) && !(await validateInput(f.t, text)))
          || (/name/i.test(f.n) && !/company|business|brand/i.test(f.n) && !looksLikeName(text))
        ) {
          const tries = Number(session.state?.tries ?? 0);
          if (looksConversational(text) || tries >= 2) {
            if (isReal) { await landIdentity(wf.a ?? {}); await markFormAbandoned(convKey).catch(() => undefined); }
            await endSession(convKey);
            return false;
          }
          await send.text(retryHint(f.t));
          await saveSession(convKey, flow.id, waiting.id, { ...(session.state ?? {}), tries: tries + 1 });
          if (isReal) await claimReply(convKey).catch(() => undefined);
          return true;   // still waiting on this field
        }
        const answers = { ...(wf.a ?? {}), [f.n]: answer };
        if (isReal) {
          await setContactAttributes(phone, { [f.n]: answer }).catch(() => undefined);
          if (contact) contact.attributes = { ...(contact.attributes ?? {}), [f.n]: answer };  // live for {{attr}} this run
        }
        if (wf.fields[wf.i + 1]) {
          await send.text(chatFieldPrompt(wf.fields[wf.i + 1]));
          await saveSession(convKey, flow.id, waiting.id, { ...(session.state ?? {}), wf: { ...wf, i: wf.i + 1, a: answers }, tries: 0 });
          if (isReal) await claimReply(convKey).catch(() => undefined);
          return true;
        }
        // Every field collected — land the identity everywhere, same as a real
        // submission: the conversation (display name + CRM phone), a REAL
        // contact (web/IG visitors have none — setContactAttributes no-ops for
        // them), the Responses view, and LeadSquared.
        if (isReal) {
          await recordFormSubmitted(convKey, phone, answers).catch(() => undefined);
          await landIdentity(answers);
        }
        const consumed = await runFrom(flow, nextNode(flow.graph, waiting.id), convKey, phone, send, isReal);
        if (isReal && consumed) await claimReply(convKey).catch(() => undefined);
        return consumed;
      }
      // Continue only on the form submission (webhook renders it as "[form] …").
      if (text.startsWith("[form]")) {
        const consumed = await runFrom(flow, nextNode(flow.graph, waiting.id), convKey, phone, send, isReal);
        if (isReal && consumed) await claimReply(convKey).catch(() => undefined);
        return consumed;
      }
      // Old menu tap → rewind. Off-script text while the native form is open →
      // nudge them back to it (the "Get Started" CTA) BEFORE giving up — this
      // was the production silence: "What course you offer??" under a form CTA
      // marked the form abandoned and returned to an AI that was switched off.
      // nudgeBack handles BOTH the nudge and, once exhausted, the hand-off to a
      // human — the old mark-abandoned-and-let-the-AI-answer path below only
      // runs when the nudge is switched off entirely, or the AI will genuinely
      // answer a real question.
      const rewound = await rewind();
      if (rewound !== null) return rewound;
      // A trigger keyword ("hi"/"menu") still restarts its flow — the nudge
      // keeps the session alive now, so without this a restart would be nudged.
      const restartedWf = await triggerByKeyword(text, convKey, phone, send, isReal, opts);
      if (restartedWf !== null) return restartedWf;
      if (await nudgeBack()) return true;
      if (isReal && await markFormAbandoned(convKey)) {
        await appendConvMessage({ conversationId: convKey, role: "assistant", body: "[form-abandoned]", source: "bot" }).catch(() => undefined);
      }
      // KEEP the session parked on the form (it TTLs out on its own). Ending it
      // here dropped a late submission on the floor: the person chatted past the
      // form, then tapped "Get Started" and submitted — but the "[form] …" reply
      // found no session and the flow never continued, forcing a full restart.
      // Restarts stay possible (trigger keywords above), old menus still rewind.
      return false;
    }

    if (waiting.type === "book") {
      const state = session.state?.book as BookState | undefined;
      const step = state
        ? await continueBooking(send, waiting.data ?? {}, state, text, {
          name: contact?.name ?? "",
          phone: (send.kind ?? "whatsapp") === "whatsapp" ? phone.replace(/\D/g, "") : "",
          channel: channelLabel((send.kind && send.kind !== "dry" ? send.kind : "whatsapp") as Platform),
          isReal,
        })
        : { kind: "nomatch" as const };
      if (step.kind === "waiting") {
        await saveSession(convKey, flow.id, waiting.id, { ...(session.state ?? {}), book: step.state, nudges: 0 });
        if (isReal) await claimReply(convKey).catch(() => undefined);
        return true;
      }
      if (step.kind === "booked") {
        const attrs = { booking_time: step.when.full, booking_date: step.when.day, booking_start: step.iso, booking_event_id: step.eventId };
        if (isReal) await setContactAttributes(phone, attrs).catch(() => undefined);
        if (contact) contact.attributes = { ...(contact.attributes ?? {}), ...attrs };   // live for {{booking_time}}
        // Filled here as well as by withVars: a chat with no saved contact yet
        // (a new web visitor, the simulator) has no contact for withVars to
        // fill from, and "{{booking_time}}" must never reach a customer.
        const confirm = fillVars(bookTexts(waiting.data ?? {}).confirmText, { ...(contact ?? {}), attributes: { ...(contact?.attributes ?? {}), ...attrs } });
        await send.text(isReal ? confirm : `(Test: nothing was added to the calendar.) ${confirm}`);
        const after = nextNode(flow.graph, waiting.id, "booked");
        if (!after) { await endSession(convKey); if (isReal) await claimReply(convKey).catch(() => undefined); return true; }
        // The steps after it can say {{booking_time}} too, contact or not.
        const consumed = await runFrom(flow, after, convKey, phone, contact ? send : withVars(send, { attributes: attrs }), isReal);
        if (isReal) await claimReply(convKey).catch(() => undefined);
        return consumed || true;
      }
      if (step.kind === "none") {
        console.warn(`[flow] book ${waiting.id}: could not book (${step.reason})`);
        await send.text(bookTexts(waiting.data ?? {}).noneText);
        const onNone = nextNode(flow.graph, waiting.id, "none");
        if (!onNone) {
          if (isReal) {
            await setConversationStatus(convKey, "escalated").catch(() => undefined);
            await claimReply(convKey).catch(() => undefined);
          }
          await endSession(convKey);
          return true;
        }
        const consumed = await runFrom(flow, onNone, convKey, phone, send, isReal);
        if (isReal) await claimReply(convKey).catch(() => undefined);
        return consumed || true;
      }
      // Not one of the offered days or times: an older menu, a restart
      // keyword, or the off-script nudge, as for any menu; else the AI.
      const rewoundBook = await rewind();
      if (rewoundBook !== null) return rewoundBook;
      const restartedBook = await triggerByKeyword(text, convKey, phone, send, isReal, opts);
      if (restartedBook !== null) return restartedBook;
      if (await nudgeBack()) return true;
      return false;
    }

    const optionId = matchOption(waiting, text);
    if (optionId) {
      // Capture the chosen option onto a contact attribute (when the node sets
      // "saveAs") so later messages can reference it, e.g. {{course}}.
      const saveAs = str(waiting.data.saveAs);
      if (isReal && saveAs) {
        const label = optionLabel(waiting, optionId);
        if (label) {
          await setContactAttributes(phone, { [saveAs]: label }).catch(() => undefined);
          if (contact) contact.attributes = { ...(contact.attributes ?? {}), [saveAs]: label };  // live for {{saveAs}} this run
        }
      }
      const next = nextNode(flow.graph, waiting.id, optionId);
      // Safety net: an unconnected "talk to agent/human" option escalates to a
      // human instead of silently dead-ending back to the menu.
      if (!next && AGENT_OPT_RE.test(optionLabel(waiting, optionId))) {
        if (isReal) {
          await send.text("Connecting you with our team — someone will reply here shortly. 🙌");
          await setConversationStatus(convKey, "escalated").catch(() => undefined);
          await claimReply(convKey).catch(() => undefined);
        }
        await endSession(convKey);
        return true;
      }
      // Branch runs carry the menu node along — dead-ended branches return to it.
      const consumed = await runFrom(flow, next, convKey, phone, send, isReal, waiting.id);
      if (isReal && consumed) await claimReply(convKey).catch(() => undefined);
      return consumed;
    }
    // Not an option of the current menu — maybe one from the menu before it.
    const rewound = await rewind();
    if (rewound !== null) return rewound;
    // Still off-script — but a trigger keyword should restart its flow even
    // mid-session (users resend "hi"/"menu" to start over). runFrom replaces the
    // open session; only genuinely off-script text falls through to the AI.
    const restarted = await triggerByKeyword(text, convKey, phone, send, isReal, opts);
    if (restarted !== null) return restarted;
    // Genuinely off-script while a menu waits → the off-script nudge (see
    // nudgeBack above): the AI takes real questions when it's ON; everything
    // else — and everything when it's OFF — gets guided back to the menu.
    if ((waiting.type === "buttons" || waiting.type === "list") && (await nudgeBack())) return true;
    return false;
  }

  // 2a. No session, but the lead came from an ad bound to a flow → start it.
  // The CTWA referral only arrives on the first inbound, so this fires once,
  // and takes precedence over keywords (the first message is rarely a keyword).
  if (opts.adFlowId && !opts.onlyFlowId) {
    const flow = await getFlow(opts.adFlowId);
    if (flow && (flow.active || opts.allowInactive) && flowAllowsChannel(flow, opts.channel)) {
      if (isReal) await setConversationKbTag(convKey, flow.primaryKbTag).catch(() => undefined);
      const start = flow.graph.nodes.find(n => n.type === "start");
      const consumed = await runFrom(flow, start ? nextNode(flow.graph, start.id) : undefined, convKey, phone, send, isReal);
      if (isReal && consumed) await claimReply(convKey).catch(() => undefined);
      if (consumed) return true;
    }
  }

  // 2a-bis. No session — was this contact armed by a broadcast? Their first reply
  // after a "bot on broadcast" send starts that flow, regardless of keyword. Real
  // WhatsApp inbounds only (broadcasts are template sends); consumed once.
  if (isReal && !opts.onlyFlowId && opts.channel?.kind !== "instagram") {
    const armedId = await takeArmedFlow(phone).catch(() => null);
    if (armedId) {
      const flow = await getFlow(armedId);
      if (flow && flow.active && flowAllowsChannel(flow, opts.channel)) {
        await setConversationKbTag(convKey, flow.primaryKbTag).catch(() => undefined);
        const start = flow.graph.nodes.find(n => n.type === "start");
        const consumed = await runFrom(flow, start ? nextNode(flow.graph, start.id) : undefined, convKey, phone, send, isReal);
        if (consumed) { await claimReply(convKey).catch(() => undefined); return true; }
      }
    }
  }

  // 2b. No session — does this message trigger a flow? (Flows fire only on their
  // platform and number-scope; the match + start lives in triggerByKeyword.)
  const triggered = await triggerByKeyword(text, convKey, phone, send, isReal, opts);
  if (triggered !== null) return triggered;

  // 2c. Nothing matched at all — no session, no keyword, no ad/armed flow. With
  // the AI switched OFF this used to be dead air ("anyone there?" → nothing).
  // Instead, open the DEFAULT flow — the active flow on this channel triggered
  // by "menu"/"hi"/"hello"/"start" — so the person lands in the guided menu;
  // from there the session + off-script nudges take over. Gated on the nudge
  // toggle (one switch owns the never-go-silent behaviour) and restricted to
  // flows that WAIT (menu/form/question): an immediately-ending flow would
  // re-fire on every message and could ping-pong with another bot forever.
  if (isReal) {
    const aiOn = process.env.LLM_BOT_ENABLED !== "false" && (await isAiEnabled().catch(() => true));
    const nudgeCfg = aiOn ? null : await getFlowNudge().catch(() => null);
    // FRESH/IDLE chats only — never hijack a conversation someone is already
    // handling: not when it's escalated (a human owns it — "our team will get
    // back to you" must not be followed by the bot re-opening the menu), and
    // not when anything went out in the last hour (mid-conversation remarks
    // aren't an invitation to restart).
    let freshChat = false;
    if (nudgeCfg?.enabled) {
      const { data: convRow } = await db().from("wa_conversations")
        .select("status, last_outbound_at").eq("id", convKey).maybeSingle();
      const lastOut = convRow?.last_outbound_at ? Date.parse(String(convRow.last_outbound_at)) : 0;
      const quiet = !lastOut || Date.now() - lastOut > 60 * 60_000;
      // ── An escalation holds the bot back, but not forever ────────────────
      //
      // "A human owns it" is true for the rest of the day and false a
      // fortnight later. Measured on a real lead, 14 Oct: escalated on
      // 1 October, nobody ever assigned (assigned_to was null), and when she
      // came back thirteen days later and sent SEVEN messages she received
      // total silence — because welcome fires once, away only out of hours,
      // the AI is switched off, and this branch is the only thing left that
      // can answer. A chat escalated to nobody had become a black hole.
      //
      // So the hold expires. Inside the window the reasoning still stands:
      // "our team will get back to you" must not be followed by the bot
      // re-opening the menu. Past it, silence is the worse failure — the
      // lead is being ignored by a queue nobody is working.
      // No outbound at all means no promise was ever made to talk over, so
      // there is nothing for the hold to protect — and holding anyway would
      // silence the lead permanently, which is the failure this whole branch
      // exists to prevent.
      const escalated = convRow?.status === "escalated";
      const holdExpired = !lastOut || Date.now() - lastOut > ESCALATION_HOLD_MS;
      freshChat = (!escalated || holdExpired) && quiet;
    }
    if (nudgeCfg?.enabled && freshChat) {
      const platform = opts.channel?.kind ?? "whatsapp";
      const DEFAULT_KW = ["menu", "hi", "hello", "start"];
      const def = (await listFlows()).filter(f => f.active)
        .filter(f => flowRunsOn(f.platform ?? "whatsapp", platform))
        .filter(f => flowAllowsChannel(f, opts.channel))
        .filter(f => f.graph.nodes.some(n => ["buttons", "list", "waform", "ask"].includes(n.type)))
        .map(f => ({ f, rank: Math.min(...f.triggerKeywords.map(k => { const i = DEFAULT_KW.indexOf(norm(k)); return i === -1 ? 99 : i; }), 99) }))
        .filter(x => x.rank < 99)
        .sort((a, b) => a.rank - b.rank)[0]?.f;
      if (def) {
        await setConversationKbTag(convKey, def.primaryKbTag).catch(() => undefined);
        const start = def.graph.nodes.find(n => n.type === "start");
        const consumed = await runFrom(def, start ? nextNode(def.graph, start.id) : undefined, convKey, phone, send, isReal);
        if (consumed) { await claimReply(convKey).catch(() => undefined); return true; }
      }
    }
  }
  return false;
}

// ── No-reply reminders (called from the cron) ─────────────────────────────────
// EVERY waiting block (buttons/list/ask/form) reminds a silent lead by default:
// once after 10 minutes, once more after a further hour — no builder config
// needed. A node's own STAGED chain overrides the default: nudge after the
// first delay, then again after each later delay (each measured from the
// PREVIOUS nudge). Replying or moving to a new node resets the chain (fresh
// session state). Legacy single-reminder configs (reminderMinutes +
// reminderText) are read as a one-step chain.
// The DEFAULT chain is admin-editable (Settings → Flow no-reply nudges, stored
// in wa_settings via getFlowReminders) — the drain fetches it once per tick and
// passes it in as `fallback`; disabled there means no default nudges at all.
function reminderSteps(data: Record<string, unknown> | undefined, fallback: { minutes: number; text: string }[]): { minutes: number; text: string }[] {
  const raw = data?.reminders;
  if (Array.isArray(raw)) {
    const chain = raw
      .map(r => ({ minutes: Math.max(0, Number((r as { minutes?: unknown })?.minutes ?? 0)), text: str((r as { text?: unknown })?.text) }))
      .filter(r => r.minutes > 0 && !!r.text.trim());
    if (chain.length) return chain;
  }
  const mins = Number(data?.reminderMinutes ?? 0);
  const text = str(data?.reminderText);
  if (mins > 0 && text.trim()) return [{ minutes: mins, text }];
  return fallback;
}

/**
 * Which number a flow reminder leaves from. WhatsApp: the number the customer
 * last wrote to (null = the main number from the environment), because that is
 * where the flow is running and the only number whose 24-hour window is open.
 * The chat's OWNER can be a counsellor's personal line the customer never wrote
 * to this time. Other platforms have one account per chat: the owner.
 */
export function flowReminderChannelId(platform: string | null | undefined, ownerChannelId: string | null, lastInboundChannelId: string | null): string | null {
  return (platform || "whatsapp") === "whatsapp" ? lastInboundChannelId : ownerChannelId;
}

/**
 * The flow a stored session is on, for the reminder sweep.
 *
 * Not getFlow(): the sweep is cron work with no caller, so getFlow would read
 * as the company and, with enforcement off (one unscoped pass over every
 * session), skip every other business's reminders. The session already names
 * its flow, and it was started through the owner-filtered lookups above; in a
 * pass with a context, ownRows keeps the flow to that business as it does the
 * sessions.
 */
async function sessionFlow(id: string): Promise<Flow | null> {
  const { data } = await ownRows(db().from("wa_flows").select("*")).eq("id", id).maybeSingle();
  return data ? mapFlow(data as Record<string, unknown>) : null;
}

export async function drainFlowReminders(max = 50, deadlineAt = Number.POSITIVE_INFINITY): Promise<number> {
  // ownRows: the cron's company pass is unconfined; without it this took every
  // business's due work as the company's (store.ts getDueScheduledCampaigns).
  const { data } = await ownRows(db().from("wa_flow_sessions").select("*")).limit(500);
  let sent = 0;
  const flowCache = new Map<string, Flow | null>();
  // Admin-editable default chain (Settings) — disabled = no default nudges;
  // node-level custom chains still fire either way.
  const defaults = await getFlowReminders();
  const fallback = defaults.enabled ? defaults.steps : [];

  // Every session's chat in a few batched reads, not one query per session.
  // Most of the 500 sessions read here are only skipped (window long closed),
  // and a round trip each was 88 of the cron's 92 seconds on 8 Dec 2026.
  // Only UUID keys are asked for: the id column is a uuid, so one other key
  // would fail the whole batch, and such a key never matched a chat anyway
  // (the old per-session read errored and skipped it — same outcome now).
  const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  const convIds = [...new Set((data ?? []).map(s => s.conversation_id as string).filter(id => UUID_RE.test(id ?? "")))];
  const convs = new Map<string, Record<string, unknown>>();
  for (let i = 0; i < convIds.length; i += 100) {
    const { data: rows } = await db().from("wa_conversations").select("*").in("id", convIds.slice(i, i + 100));
    for (const r of (rows ?? []) as Record<string, unknown>[]) convs.set(r.id as string, r);
  }

  for (const s of data ?? []) {
    if (Date.now() > deadlineAt) break;
    if (sent >= max) break;
    const convKey = s.conversation_id as string;
    if (convKey.startsWith("sim:")) continue;                       // simulator sessions
    const state = ((s.state as Record<string, unknown>) ?? {});

    if (!flowCache.has(s.flow_id as string)) flowCache.set(s.flow_id as string, await sessionFlow(s.flow_id as string));
    const flow = flowCache.get(s.flow_id as string);
    if (!flow?.active) continue;
    const node = nodeById(flow.graph, s.current_node as string);
    const reminders = reminderSteps(node?.data as Record<string, unknown> | undefined, fallback);
    if (!node || !reminders.length) continue;

    // Which nudge is next? Legacy boolean `reminded` counts as one already sent.
    const sentCount = Number(state.remindersSent ?? (state.reminded ? 1 : 0));
    if (sentCount >= reminders.length) continue;                    // whole chain delivered
    const step = reminders[sentCount];
    // Each delay is measured from the previous send: updated_at re-stamps on every
    // nudge (and on node entry), so the chain fires step-by-step, not all at once.
    if (Date.now() - new Date(s.updated_at as string).getTime() < step.minutes * 60_000) continue;

    // Meta compliance: free-form sends only inside the 24h customer window.
    const conv = convs.get(convKey);
    if (!conv?.phone || !conv.last_inbound_at) continue;
    if (Date.now() - new Date(conv.last_inbound_at as string).getTime() > 23.5 * 3600_000) continue;

    // Stop-on-reply, incl. OFF-SCRIPT free-text the AI answers WITHOUT advancing the
    // flow (e.g. the lead asks a question instead of tapping a button): if any inbound
    // landed after we entered this node or sent the last nudge, the lead is engaged —
    // don't nudge "you haven't replied". updated_at re-stamps on node entry and on
    // every send, so last_inbound_at > updated_at means "replied since we last acted".
    if (new Date(conv.last_inbound_at as string) > new Date(s.updated_at as string)) continue;

    // The sending number, decided BEFORE the claim so a skip doesn't use up a
    // step of the chain. Nothing automatic leaves a counsellor's personal line
    // or a broadcast-only number.
    const kind = (conv.platform as string) || "whatsapp";
    let lastInboundChannelId: string | null = null;
    if (kind === "whatsapp") {
      const { data: lastIn } = await db().from("wa_conv_messages").select("channel_id")
        .eq("conversation_id", convKey).eq("source", "inbound").order("created_at", { ascending: false }).limit(1).maybeSingle();
      lastInboundChannelId = (lastIn?.channel_id as string | null) ?? null;
    }
    const sendFrom = flowReminderChannelId(kind, (conv.channel_id as string | null) ?? null, lastInboundChannelId);
    const channel = kind === "whatsapp"
      ? await whatsappChannelOrMain(sendFrom)
      : sendFrom ? (await getChannel(sendFrom)) ?? undefined : undefined;
    if (noAutomation(channel)) continue;

    // Atomic claim BEFORE sending — compare-and-swap on the exact updated_at we read.
    // Only the cron tick that still sees this timestamp wins, so overlapping ticks
    // (the 1-min pinger + GitHub */5) can't double-send the same nudge. A customer
    // reply advances the session (new updated_at), so the CAS also fails then and the
    // stale nudge is suppressed — stop-on-reply for free. The claim re-stamps
    // updated_at, arming the timer for the next step in the chain.
    const nextState = { ...state, remindersSent: sentCount + 1 };
    delete (nextState as Record<string, unknown>).reminded;          // drop legacy flag
    const claimed = await db().from("wa_flow_sessions")
      .update({ state: nextState, updated_at: new Date().toISOString() })
      .eq("conversation_id", convKey).eq("updated_at", s.updated_at as string)
      .select("conversation_id");
    if (!claimed.data?.length) continue;                            // another tick won / customer replied

    // Each platform's own sender (reminders used to go through the WhatsApp
    // sender for every platform, so Instagram/Messenger/web-chat sessions never
    // actually received theirs), from the number chosen above.
    let sender: FlowSender;
    if (kind === "instagram") { if (!channel) continue; sender = igSender(convKey, conv.phone as string, channel); }
    else if (kind === "messenger") { if (!channel) continue; sender = fbSender(convKey, conv.phone as string, channel); }
    else if (kind === "webchat") sender = webchatSender(convKey, []);   // appended to the conversation; the widget polls it up
    else sender = realSender(convKey, conv.phone as string, channel);
    const r = await sender.text(step.text);
    if (!r.error) sent++;
  }
  return sent;
}

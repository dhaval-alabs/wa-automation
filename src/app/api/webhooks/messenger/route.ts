export const maxDuration = 180;   // inline transcription + LLM reply — match WhatsApp so a slow turn isn't killed
import { entitlementsFor } from "@/lib/entitlements";
import { NextResponse, after } from "next/server";
import { constEq, verifyMetaSignature } from "@/lib/apiauth";
import { getChannelByPageId, type Channel } from "@/lib/channels";
import { getOrCreateConversation, appendConvMessage, touchInbound, touchOutbound, getConvHistory, addOptout, optoutSet, escalateConversation, setConversationAvatar, setConversationComment, incAiReplies, claimWebhookEvent, getContactByPhone, setConversationLeadPhone, landCapturedLead, upsertContacts, logSendFailure, type Conversation } from "@/lib/store";
import { pushChatActivity, phoneFromAttributes, extractPhone, createOrUpdateLead } from "@/lib/leadsquared";
import { fetchLeadgen } from "@/lib/ads";
import { generateReply, deferredToTeam } from "@/lib/llm";
import { isAiEnabled } from "@/lib/messaging-settings";
import { aiReplyPlan, noteAudienceSkip } from "@/lib/aiaudienceplan";
import { noteAiReply } from "@/lib/store";
import { downloadRemoteMedia, transcribeAudio } from "@/lib/voice";
import { uploadAudio, uploadMedia } from "@/lib/mediastore";
import { sendFbMessage, getFbProfile, sendTypingOn, sendFbPrivateReply, replyToFbComment, type FbCreds, type FbButton } from "@/lib/messenger";
import { matchCommentRule, claimComment, bumpRuleMatch } from "@/lib/fbcomments";
import { handleFlowMessage } from "@/lib/flowengine";
import { withTenantIfEnabled } from "@/lib/tenantcontext";
import { emitOutbound, conversationEvent, phoneDigits } from "@/lib/integrations/outbound";
import { isOptOutWord } from "@/lib/optwords";
import { discloseBeforeFirstAnswer } from "@/lib/aidisclosure";

const AI_REPLY_CAP = 6;   // safety cap before escalating a runaway thread to a human
const CLOSING_MSG = "Thanks for reaching out! 🙌 Our team will connect with you shortly.";

// GET — Meta webhook verification handshake (same Meta app as WhatsApp/Instagram).
// Accepts the Messenger-specific verify token, or falls back to the WhatsApp one
// (META_WA_WEBHOOK_VERIFY_TOKEN) so a separate token never has to be configured —
// mirrors the Instagram webhook.
export async function GET(req: Request) {
  const url = new URL(req.url);
  const mode = url.searchParams.get("hub.mode");
  const token = url.searchParams.get("hub.verify_token");
  const challenge = url.searchParams.get("hub.challenge");
  const ok = constEq(token ?? "", process.env.META_WEBHOOK_VERIFY_TOKEN)
          || constEq(token ?? "", process.env.META_WA_WEBHOOK_VERIFY_TOKEN);
  if (mode === "subscribe" && ok) {
    return new NextResponse(challenge ?? "", { status: 200 });
  }
  return new NextResponse("Forbidden", { status: 403 });
}

// POST — Facebook Messenger events (webhook object: "page"). Verifies
// X-Hub-Signature-256 with the app secret. entry.id is the Page id.
export async function POST(req: Request) {
  const raw = await req.text();
  if (!verifyMetaSignature(raw, req.headers.get("x-hub-signature-256"), process.env.META_APP_SECRET)) {
    return new NextResponse("Invalid signature", { status: 401 });
  }

  try {
    const body = JSON.parse(raw);
    for (const entry of body.entry ?? []) {
      const channel = await getChannelByPageId(String(entry.id ?? ""));
      if (!channel || !channel.active) {
        // Events ARE arriving but nothing stores them — almost always the cause of
        // "Facebook 0" in Live Chat: no active Messenger channel matches this Page.
        console.warn(`[fb webhook] received events for Page ${entry.id} but no ACTIVE Messenger channel matches that Page ID — add/activate a Facebook channel with this exact Page ID in the portal (Settings → Channels).`);
        continue;
      }
      // One tenant context for the whole entry — see the Instagram webhook for
      // why the batch is scoped once and why the Page lookup above is not.
      await withTenantIfEnabled(channel.tenantId, async () => {
        for (const ev of (entry.messaging as Record<string, unknown>[]) ?? []) {
          try { await handleMessage(channel, ev); }
          catch (e) { console.error("[fb webhook] message", e); }
        }
        // Page changes: feed → post comments (comment-to-DM); leadgen → Instant Form leads.
        for (const change of (entry.changes as Record<string, unknown>[]) ?? []) {
          if (change.field === "leadgen") {
            try { await handleLeadgen(channel, change.value as Record<string, unknown>); }
            catch (e) { console.error("[fb webhook] leadgen", e); }
          } else if (change.field === "feed") {
            try { await handleComment(channel, change.value as Record<string, unknown>); }
            catch (e) { console.error("[fb webhook] comment", e); }
          }
        }
      });
    }
  } catch (err) {
    console.error("[fb webhook] parse error:", err);
  }
  return NextResponse.json({ received: true });
}

function credsOf(channel: Channel): FbCreds {
  return { pageId: channel.pageId ?? "", token: channel.token };
}

// Inbound message → conversation + grounded in-window AI reply.
async function handleMessage(channel: Channel, ev: Record<string, unknown>) {
  const senderId = String((ev.sender as Record<string, unknown>)?.id ?? "");
  const msg = ev.message as Record<string, unknown> | undefined;
  // A quick-reply tap carries its payload; treat its title/payload as the text.
  const quickReply = (msg?.quick_reply as Record<string, unknown> | undefined)?.payload as string | undefined;
  let text = (msg?.text as string) ?? quickReply ?? "";
  let mediaUrl: string | null = null;
  let mediaType: string | null = null;
  // Inbound media → re-host for Live Chat. Voice notes are transcribed so they're
  // answered like text; images/videos are stored for display only.
  if (!text.trim() && senderId && !(msg?.is_echo as boolean)) {
    const atts = (msg?.attachments as { type?: string; payload?: { url?: string } }[]) ?? [];
    const att = atts.find(a => a.type === "audio" || a.type === "image" || a.type === "video");
    const url = att?.payload?.url;
    if (url && att) {
      const media = await downloadRemoteMedia(url);
      if (media) {
        if (att.type === "audio") {
          // Voice-note transcription is a Scale feature (entitlements.ts).
          const t = (await entitlementsFor(channel.tenantId)).features.has("voice") ? await transcribeAudio(media) : null;
          if (t) text = t;
          mediaUrl = await uploadAudio(media.data, media.mimeType, { tenantId: channel.tenantId });
        } else {
          mediaUrl = await uploadMedia(media.data, media.mimeType, { tenantId: channel.tenantId });
        }
        mediaType = mediaUrl ? media.mimeType : null;
      }
    }
  }
  // Ignore echoes; drop only truly empty events (no text AND no media).
  if (!senderId || (msg?.is_echo as boolean) || (!text.trim() && !mediaUrl)) return;

  // Idempotency: Meta redelivers messaging events on timeout/non-2xx. Claim the
  // message id (mid) so a redelivery can't double-fire AI replies.
  const mid = String(msg?.mid ?? "");
  if (mid && !(await claimWebhookEvent(`fb:${mid}`))) return;

  // Opt-out (STOP) honored like WhatsApp/Instagram.
  if (isOptOutWord(text)) { await addOptout(senderId, "messenger stop"); return; }   // English, Arabic or Hindi (optwords.ts)
  if ((await optoutSet()).has(senderId.slice(-10))) return;

  let conv = await getOrCreateConversation(senderId, "", channel.id, "messenger");
  const isNewChat = conv.isNew === true;
  // Webhooks only carry the PSID — resolve the display name + avatar once.
  if (!conv.name || !conv.avatarUrl) {
    const prof = await getFbProfile(credsOf(channel), senderId);
    if (prof.name && !conv.name) conv = await getOrCreateConversation(senderId, prof.name, channel.id, "messenger");
    if (prof.profilePic && !conv.avatarUrl) await setConversationAvatar(conv.id, prof.profilePic).catch(() => undefined);
  }
  await appendConvMessage({ conversationId: conv.id, role: "user", body: text, source: "inbound", channelId: channel.id, mediaUrl, mediaType });
  await touchInbound(conv.id, text || (mediaType?.startsWith("video/") ? "🎥 Video" : "📷 Photo"));   // opens / refreshes the 24h window
  // Capture a phone the lead types (Messenger has no number of its own) so the
  // chat can be matched to a CRM lead by phone — now and on later messages.
  if (!conv.leadPhone) {
    const shared = extractPhone(text);
    if (shared) {
      await setConversationLeadPhone(conv.id, shared).catch(() => undefined);
      conv = { ...conv, leadPhone: shared };
      // New number → a Contacts row tagged messenger; a returning lead → their
      // existing contact gains the tag and this chat picks up their known name.
      await landCapturedLead(conv.phone, shared, "messenger");
    }
  }
  // Someone new — named, and with a number if their first message had one.
  if (isNewChat) emitOutbound(conversationEvent("lead.created", conv, { text: text || "📷 Photo" }));
  if (text.trim()) after(() => syncFbToLsq(channel, conv, text, "inbound", "lead"));   // mirror to LeadSquared timeline

  // A media-only message is stored + shown in Live Chat; don't run the bot on
  // empty text (an agent replies manually).
  if (!text.trim()) return;
  if (!conv.botEnabled) return;
  // Chatbot flows run BEFORE the AI (mirrors WhatsApp/Instagram): a keyword/menu
  // flow scoped to this Page handles the message; otherwise fall through to the AI.
  const flowHandled = await handleFlowMessage(conv.id, senderId, text, { channel }).catch(() => false);
  if (flowHandled) return;
  await aiRespond(channel, conv, text);
}

// An Instant-Form (Lead Ad) submission arrived. Fetch the answers and land the
// lead in the platform: create/enrich a Contact and mirror it to LeadSquared —
// exactly like a lead from any other channel. Never throws; idempotent (Meta
// redelivers leadgen events). Contacts are phone-keyed, so a phone is required.
async function handleLeadgen(channel: Channel, value: Record<string, unknown>) {
  const leadgenId = String(value?.leadgen_id ?? "");
  if (!leadgenId) return;
  if (!(await claimWebhookEvent(`leadgen:${leadgenId}`))) return;   // process once
  const lead = await fetchLeadgen(leadgenId, credsOf(channel).token);
  if (!lead) return;
  if (!lead.phone) { console.warn(`[leadgen] lead ${leadgenId} (form ${lead.formId}) has no phone — not stored (contacts are phone-keyed).`); return; }

  const attributes: Record<string, string> = { source: "Meta Lead Ad" };
  if (lead.formId) attributes.meta_form_id = lead.formId;
  attributes.meta_lead_id = leadgenId;   // Meta's id for this lead: what a conversion is credited to
  if (value?.ad_id) attributes.ad_id = String(value.ad_id);
  if (lead.city) attributes.city = lead.city;
  await upsertContacts([{ phone: lead.phone, name: lead.fullName || undefined, email: lead.email || undefined, tags: ["meta-lead-ad"], attributes }], "meta_lead_ad").catch(() => {});
  // A new lead with no chat yet — once, since the leadgen id was claimed above.
  emitOutbound({
    key: "lead.created", channelId: channel.id, platform: "messenger", leadForm: true,
    phone: phoneDigits(lead.phone), name: lead.fullName || "", email: lead.email || undefined,
    ids: { metaLeadId: leadgenId }, dedupeKey: `lead:${leadgenId}`,
  });
  await createOrUpdateLead({
    phone: lead.phone, name: lead.fullName || undefined, source: "Meta Lead Ad",
    fields: [
      ...(lead.email ? [{ Attribute: "EmailAddress", Value: lead.email }] : []),
      ...(lead.city ? [{ Attribute: "mx_City", Value: lead.city }] : []),
    ],
  }).catch(() => {});
}

// Mirror a Messenger message onto the lead's LeadSquared timeline. FB users have
// no phone, so the lead is matched by a phone shared in chat / captured by a flow
// (Messenger has no handle field). Never throws.
async function syncFbToLsq(channel: Channel, conv: Conversation, body: string, direction: "inbound" | "outbound", via: "lead" | "bot" | "agent") {
  try {
    const phone = conv.leadPhone || phoneFromAttributes((await getContactByPhone(conv.phone).catch(() => null))?.attributes);
    if (!phone) return;   // no phone to match a CRM lead — skip
    await pushChatActivity({ phone, direction, body, via, channel: "Messenger", source: channel.crmSource || undefined });
  } catch { /* CRM sync must never break Messenger handling */ }
}

// Grounded AI responder. A direct DM (no commentId) replies in the DM and is
// uncapped. A comment-triggered reply (commentId set) posts PUBLICLY under the
// comment and is capped — after AI_REPLY_CAP replies (or when the model
// escalates) it sends a hand-off message and escalates to Live Chat for a human.
async function aiRespond(channel: Channel, conv: Conversation, userText: string, commentId?: string) {
  // Global AI switch (Settings → AI auto-replies) — a human turned the AI off.
  if (!(await isAiEnabled())) return;
  // Who the AI answers (aiaudience.ts). Unsure who this is → the AI stays out.
  const plan = await aiReplyPlan(conv, channel).catch(() => null);
  if (!plan) return;
  if (!plan.answer) { await noteAudienceSkip(conv.id); return; }
  const creds = credsOf(channel);
  const now = new Date().toISOString();
  const deliver = async (msg: string): Promise<boolean> => {
    const r = commentId ? await replyToFbComment(creds, commentId, msg) : await sendFbMessage(creds, conv.phone, msg, { lastInboundAt: now });
    if (!r.ok) {
      console.warn("[fb webhook] ai reply blocked:", "blockedBy" in r ? r.blockedBy : undefined, r.error);
      await logSendFailure(conv.id, channel.id, r.error || "unknown error");
    }
    return r.ok;
  };
  const closeOut = async () => { if (await deliver(CLOSING_MSG)) await noteAiReply(conv.id); await escalateConversation(conv.id); };

  // The cap applies to comment-triggered AI only; direct DMs stay uncapped.
  if (commentId && conv.aiReplyCount >= AI_REPLY_CAP) { await closeOut(); return; }
  if (!commentId) await sendTypingOn(creds, conv.phone);

  const history = await getConvHistory(conv.id, 20);
  // Conversation pin / flow-stamped KB tag → this Page's persona + allocated KB
  // → global (used to hardcode a null KB scope and skip the conversation pin).
  const r = await generateReply(history.map(h => ({ role: h.role, body: h.body.replace(/^\[comment\] /, ""), mediaUrl: h.mediaUrl, mediaType: h.mediaType })), conv.phone, plan.agentId, plan.kbTag, false, "messenger");
  if (!r.reply || r.escalate) { await closeOut(); return; }

  // First answer in this DM: one line saying it's an AI (aidisclosure.ts).
  // Not on public comment replies: a second public comment would be noise.
  if (!commentId) await discloseBeforeFirstAnswer(conv, userText, async line => ({ ok: await deliver(line) }));
  if (!(await deliver(r.reply))) return;
  // Tag comment replies so Live Chat shows them as comment replies, not DMs.
  await appendConvMessage({ conversationId: conv.id, role: "assistant", body: commentId ? `[comment] ${r.reply}` : r.reply, source: "bot", channelId: channel.id });
  await touchOutbound(conv.id, r.reply);
  await noteAiReply(conv.id);
  if (deferredToTeam(r)) await escalateConversation(conv.id);   // the reply said the team would confirm — tell them
  const aiReply = r.reply;   // capture (closure loses the non-null narrowing)
  if (!commentId) after(() => syncFbToLsq(channel, conv, aiReply, "outbound", "bot"));   // DM AI replies → LeadSquared
  if (commentId) await incAiReplies(conv.id, conv.aiReplyCount);
}

// Comment → ManyChat-style automation. Matches the comment against the saved
// rules (per-post + keyword), then sends ONE private reply / DM (the comment is
// the opt-in; Meta allows a single private reply per comment) with an optional
// link button, plus an optional public reply. When no rule matches, the AI
// answers the comment publicly (capped). Most comments match nothing → no DM.
async function handleComment(channel: Channel, value: Record<string, unknown>) {
  // Page feed events also cover posts, reactions and shares — only NEW comments.
  if (String(value.item ?? "") !== "comment" || String(value.verb ?? "") !== "add") return;
  const commentId = String(value.comment_id ?? "");
  const text = String(value.message ?? "");
  const from = (value.from as Record<string, unknown>) ?? {};
  const fromId = String(from.id ?? "");
  const fromName = String(from.name ?? "");
  // Webhook post_id is the {pageId}_{postId} form — matches fetchFbPosts ids.
  const postId = String(value.post_id ?? "") || null;
  if (!commentId || !text) return;
  if (fromId && channel.pageId && fromId === channel.pageId) return;   // never reply to ourselves

  const rule = await matchCommentRule(text, postId, channel.id);

  // No fixed rule matched → let the AI answer the comment publicly, capped and
  // escalating to a human after AI_REPLY_CAP replies.
  if (!rule) {
    if (!(await claimComment(commentId, null))) return;
    const conv = await getOrCreateConversation(fromId, fromName, channel.id, "messenger");
    // This thread came from a COMMENT → keep it in the Comments section.
    await setConversationComment(conv.id, true);
    if (!conv.botEnabled) return;   // a human is handling this thread
    // Marker so Live Chat shows this came from a COMMENT, not a DM.
    await appendConvMessage({ conversationId: conv.id, role: "user", body: `[comment] ${text}`, source: "inbound", channelId: channel.id });
    await touchInbound(conv.id, `[comment] ${text}`);   // so the sidebar sorts/previews on this, not a stale DM
    await aiRespond(channel, conv, text, commentId);
    return;
  }

  // Idempotency: claim the comment so a webhook redelivery can't double-DM.
  if (!(await claimComment(commentId, rule.id))) return;

  // Same conversation bookkeeping as the no-rule branch above, so a
  // rule-matched private reply shows up in Live Chat too — previously this
  // branch sent straight to Meta with no appendConvMessage call, so the DM
  // delivered but the portal had no record of the thread at all.
  const conv = await getOrCreateConversation(fromId, fromName, channel.id, "messenger");
  await setConversationComment(conv.id, true);
  await appendConvMessage({ conversationId: conv.id, role: "user", body: `[comment] ${text}`, source: "inbound", channelId: channel.id });
  await touchInbound(conv.id, `[comment] ${text}`);

  const creds = credsOf(channel);
  const buttons: FbButton[] = rule.buttonUrl
    ? [{ type: "web_url", url: rule.buttonUrl, title: (rule.buttonLabel || "Open link").slice(0, 20) }]
    : [];
  const sent = await sendFbPrivateReply(creds, commentId, rule.dmMessage, buttons);
  if (!sent.ok) { console.warn("[fb webhook] comment DM blocked:", sent.blockedBy, sent.error); return; }

  await appendConvMessage({ conversationId: conv.id, role: "assistant", body: rule.dmMessage, source: "bot", channelId: channel.id });
  await touchOutbound(conv.id, rule.dmMessage);
  await bumpRuleMatch(rule.id, rule.matchCount);
  if (rule.publicReply) {
    await replyToFbComment(creds, commentId, rule.publicReply).catch(e => console.error("[fb webhook] public reply", e));
  }
}

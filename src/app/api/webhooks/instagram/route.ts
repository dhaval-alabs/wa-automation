export const maxDuration = 180;   // inline transcription + LLM reply — match WhatsApp so a slow turn isn't killed
import { entitlementsFor } from "@/lib/entitlements";
import { NextResponse, after } from "next/server";
import { constEq, verifyMetaSignature } from "@/lib/apiauth";
import { getChannelByIgId, repairIgChannelId, type Channel } from "@/lib/channels";
import {
  getOrCreateConversation, appendConvMessage, touchInbound, getConvHistory, getContactByPhone, setConversationLeadPhone, landCapturedLead,
  addOptout, optoutSet, incAiReplies, escalateConversation, setConversationAvatar, setConversationComment, touchOutbound, claimWebhookEvent, logSendFailure, type Conversation,
} from "@/lib/store";
import { pushIgActivity, phoneFromAttributes, extractPhone } from "@/lib/leadsquared";
import { generateReply, deferredToTeam } from "@/lib/llm";
import { isAiEnabled } from "@/lib/messaging-settings";
import { aiReplyPlan, noteAudienceSkip } from "@/lib/aiaudienceplan";
import { noteAiReply } from "@/lib/store";
import { downloadRemoteMedia, transcribeAudio } from "@/lib/voice";
import { uploadAudio, uploadMedia } from "@/lib/mediastore";
import { sendIgMessage, sendPrivateReply, sendIgButtons, replyToComment, getIgProfile, getFollowStatus, sendTypingOn, type IgCreds, type IgButton } from "@/lib/instagram";
import { getSequenceByTrigger, enroll, matchKeywordSequence, enrolStoryReply } from "@/lib/sequences";
import { handleFlowMessage } from "@/lib/flowengine";
import { matchCommentRule, claimComment, bumpRuleMatch, getCommentRule, setFollowGate, getFollowGate, clearFollowGate, type IgCommentRule } from "@/lib/igcomments";
import { withTenantIfEnabled } from "@/lib/tenantcontext";
import { emitOutbound, conversationEvent } from "@/lib/integrations/outbound";
import { isOptOutWord } from "@/lib/optwords";
import { discloseBeforeFirstAnswer } from "@/lib/aidisclosure";

// A user replying to a follow-gate prompt to confirm they followed.
const CONFIRM_RE = /\b(follow(ed)?|done|finished|ok(ay)?|got\s?it|✅)\b/i;
// Max AI auto-replies per conversation before handing off to a human.
const AI_REPLY_CAP = 3;
const CLOSING_MSG = "Thanks for reaching out! 🙌 Our team will connect with you shortly.";

// GET — Meta webhook verification handshake. Accepts a dedicated Instagram
// verify token (INSTAGRAM_WEBHOOK_VERIFY_TOKEN) and falls back to the WhatsApp
// one, so IG can use a different token without re-verifying WhatsApp.
export async function GET(req: Request) {
  const url = new URL(req.url);
  const mode = url.searchParams.get("hub.mode");
  const token = url.searchParams.get("hub.verify_token");
  const challenge = url.searchParams.get("hub.challenge");
  const ok = constEq(token ?? "", process.env.INSTAGRAM_WEBHOOK_VERIFY_TOKEN)
          || constEq(token ?? "", process.env.META_WA_WEBHOOK_VERIFY_TOKEN);
  if (mode === "subscribe" && ok) {
    return new NextResponse(challenge ?? "", { status: 200 });
  }
  return new NextResponse("Forbidden", { status: 403 });
}

// POST — IG messaging + comment events. Verifies X-Hub-Signature-256 with the
// INSTAGRAM app secret (Instagram-login has its own app id/secret, distinct from
// the Facebook/WhatsApp app secret); falls back to the WA secret if unset.
export async function POST(req: Request) {
  const raw = await req.text();
  const secret = process.env.INSTAGRAM_APP_SECRET || process.env.META_WA_WEBHOOK_SECRET;
  if (!verifyMetaSignature(raw, req.headers.get("x-hub-signature-256"), secret)) {
    return new NextResponse("Invalid signature", { status: 401 });
  }

  try {
    const body = JSON.parse(raw);
    for (const entry of body.entry ?? []) {
      // entry.id is the IG professional account id → resolves the channel.
      const entryId = String(entry.id ?? "");
      let channel = await getChannelByIgId(entryId);
      // A channel saved with the APP-SCOPED id can never match entry.id, so the
      // account reads as connected and receives nothing at all. Rather than drop
      // the events, prove which stored token owns this account and correct the
      // row — once, after which it matches directly.
      if (!channel) channel = await repairIgChannelId(entryId);
      if (!channel || !channel.active) {
        console.warn(`[ig webhook] received events for IG account ${entryId} but no ACTIVE Instagram channel matches that account id — check the Instagram channel in the portal (and that its token hasn't expired).`);
        continue;
      }

      // Past this point every read and write belongs to the channel's tenant,
      // so open ONE context for the whole entry rather than one per event: the
      // channel is already resolved and a single token covers the batch.
      //
      // The channel lookups above stay deliberately unscoped. wa_channels is
      // how the tenant is discovered in the first place, so it cannot be read
      // through a client that already has to know which tenant to confine to.
      //
      // `chan` exists because `channel` is a `let` that repairIgChannelId may
      // reassign — TypeScript does not carry the non-null narrowing into an
      // async closure over a mutable binding.
      const chan = channel;
      await withTenantIfEnabled(chan.tenantId, async () => {
        for (const ev of (entry.messaging as Record<string, unknown>[]) ?? []) {
          try {
            if (ev.postback) await handlePostback(chan, ev);
            else await handleMessage(chan, ev);
          } catch (e) { console.error("[ig webhook] message", e); }
        }
        for (const change of (entry.changes as Record<string, unknown>[]) ?? []) {
          if (change.field !== "comments") continue;
          try { await handleComment(chan, change.value as Record<string, unknown>); }
          catch (e) { console.error("[ig webhook] comment", e); }
        }
      });
    }
  } catch (err) {
    console.error("[ig webhook] parse error:", err);
  }
  return NextResponse.json({ received: true });
}

function credsOf(channel: Channel): IgCreds {
  return { igUserId: channel.igUserId ?? "", token: channel.token };
}

// Mirror an Instagram message to the lead's LeadSquared timeline. IG users have
// no phone, so we match by a phone they've shared (saved as a contact attribute)
// first, then by @handle (needs LSQ_IG_HANDLE_FIELD). Best-effort — never blocks.
async function syncIgToLsq(channel: Channel, conv: Conversation, body: string, direction: "inbound" | "outbound", via: "lead" | "bot" | "agent") {
  try {
    const handle = conv.name && conv.name.startsWith("@") ? conv.name : null;
    const phone = conv.leadPhone || phoneFromAttributes((await getContactByPhone(conv.phone).catch(() => null))?.attributes);
    if (!phone && !handle) return;
    await pushIgActivity({ igUserId: conv.phone, handle, phone, direction, body, via, source: channel.crmSource || undefined });
  } catch { /* CRM sync must never break IG handling */ }
}

// Inbound DM → conversation + grounded in-window AI reply.
async function handleMessage(channel: Channel, ev: Record<string, unknown>) {
  const senderId = String((ev.sender as Record<string, unknown>)?.id ?? "");
  const msg = ev.message as Record<string, unknown> | undefined;
  let text = (msg?.text as string) ?? "";
  let mediaUrl: string | null = null;     // inbound media (voice/image/video), re-hosted for Live Chat
  let mediaType: string | null = null;
  // Inbound media DM → re-host so it shows in Live Chat. Voice notes are also
  // transcribed (Gemini) so they're answered like text; images/videos are stored
  // for display only (an agent replies manually).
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

  // Idempotency: Meta redelivers IG messaging events on timeout/non-2xx.
  // Claim the message id (mid) so a redelivery can't double-fire AI replies,
  // sends or sequence enrollment.
  const mid = String(msg?.mid ?? "");
  if (mid && !(await claimWebhookEvent(`ig:${mid}`))) return;

  if (isOptOutWord(text)) { await addOptout(senderId, "ig stop"); return; }   // English, Arabic or Hindi (optwords.ts)
  if ((await optoutSet()).has(senderId.slice(-10))) return;

  let conv = await getOrCreateConversation(senderId, "", channel.id, "instagram");
  const isNewChat = conv.isNew === true;
  // Webhooks only carry the IGSID. Resolve the @handle once (while still
  // unnamed) so Live Chat shows a real profile instead of the raw id.
  if (!conv.name || !conv.avatarUrl) {
    const prof = await getIgProfile(credsOf(channel), senderId);
    const display = prof.username ? `@${prof.username}` : prof.name;
    if (display) conv = await getOrCreateConversation(senderId, display, channel.id, "instagram");
    if (prof.profilePic && !conv.avatarUrl) await setConversationAvatar(conv.id, prof.profilePic).catch(() => undefined);
  }
  if (conv.isComment) await setConversationComment(conv.id, false);   // a real DM → move to Chats
  await appendConvMessage({ conversationId: conv.id, role: "user", body: text, source: "inbound", channelId: channel.id, mediaUrl, mediaType });
  await touchInbound(conv.id, text || (mediaType?.startsWith("video/") ? "🎥 Video" : "📷 Photo"));   // opens / refreshes the 24-hour window
  // Capture a phone the lead shares (IG has no number of its own) so the chat can
  // be matched to a CRM lead by phone, now and on later messages.
  if (!conv.leadPhone) {
    const shared = extractPhone(text);
    if (shared) {
      await setConversationLeadPhone(conv.id, shared).catch(() => undefined);
      conv = { ...conv, leadPhone: shared };
      // New number → a Contacts row tagged instagram; a returning lead → their
      // existing contact gains the tag and this chat picks up their known name.
      await landCapturedLead(conv.phone, shared, "instagram");
    }
  }
  // Someone new — named, and with a number if their first message had one.
  if (isNewChat) emitOutbound(conversationEvent("lead.created", conv, { text: text || "📷 Photo" }));
  after(() => syncIgToLsq(channel, conv, text, "inbound", "lead"));   // mirror to LeadSquared timeline

  // Follow-gate: if this user is waiting to unlock a reward, a confirmation
  // message ("done" / "followed") re-checks their follow and delivers (or re-prompts).
  const gate = await getFollowGate(senderId);
  if (gate && CONFIRM_RE.test(text)) { await resolveFollowGate(channel, senderId, gate.ruleId); return; }

  // Story-reply automation: a reply to one of our stories carries reply_to.story.
  // If a story_reply sequence is configured (optionally keyword-gated), enrol
  // the sender and let the drip drive — no double AI reply. Every reply is a
  // new action, so a completed story journey starts again (at most once a day;
  // never one part-way through: sequences.ts enrolStoryReply). When they can't
  // be enrolled the message is handled like any other below, never dropped.
  const repliedToStory = !!(msg?.reply_to as Record<string, unknown> | undefined)?.story;
  if (repliedToStory) {
    const seq = await getSequenceByTrigger("story_reply");
    const gated = !!seq && (!seq.triggerValue || text.toLowerCase().includes(seq.triggerValue.toLowerCase()));
    const res = seq && gated ? await enrolStoryReply(seq.id, { phone: senderId, conversationId: conv.id }).catch(() => ({ enrolled: false, reason: "enrolment failed", decision: null })) : null;
    // Why a story reply did or didn't enrol, for the logs. No message text.
    console.log(JSON.stringify({ tag: "ig_story_reply", hasSeq: !!seq, seqId: seq?.id ?? null, gated, enrolled: res?.enrolled ?? false, decision: res?.decision ?? null, reason: res?.reason ?? null }));
    if (res?.enrolled) return;
  }

  if (!conv.botEnabled) return;

  // Chatbot flows (platform='instagram') run first; AI is the fallback.
  const flowHandled = await handleFlowMessage(conv.id, senderId, text, { channel }).catch(() => false);
  if (flowHandled) return;

  // Keyword-triggered sequence opts the sender into a timed drip; suppress AI.
  const kwSeq = await matchKeywordSequence("instagram", text).catch(() => null);
  if (kwSeq) { await enroll(kwSeq.id, { phone: senderId, platform: "instagram", conversationId: conv.id, restart: true }); return; }

  await aiRespond(channel, conv, text);
}

// Shared AI responder with a per-conversation cap. Generates a grounded reply;
// after AI_REPLY_CAP replies (or when the model escalates) it sends a hand-off
// message and escalates the conversation to the portal (Live Chat, needs human).
// `commentId` set → first contact is the one-time private reply + a public reply.
async function aiRespond(channel: Channel, conv: Conversation, userText: string, commentId?: string) {
  // Global AI switch (Settings → AI auto-replies) — a human turned the AI off.
  if (!(await isAiEnabled())) return;
  // Who the AI answers (aiaudience.ts). Unsure who this is → the AI stays out.
  const plan = await aiReplyPlan(conv, channel).catch(() => null);
  if (!plan) return;
  if (!plan.answer) { await noteAudienceSkip(conv.id); return; }
  const creds = credsOf(channel);
  const now = new Date().toISOString();
  // Comment-triggered AI replies PUBLICLY under the comment (never a DM).
  // DM-triggered AI replies in the DM. (Rule-based comment-to-DM is separate and
  // intentionally DMs — handled in handleComment.)
  const deliver = async (msg: string): Promise<boolean> => {
    const r = commentId ? await replyToComment(creds, commentId, msg) : await sendIgMessage(creds, conv.phone, msg, { lastInboundAt: now });
    if (!r.ok) {
      console.warn("[ig webhook] ai reply blocked:", "blockedBy" in r ? r.blockedBy : undefined, r.error);
      await logSendFailure(conv.id, channel.id, r.error || "unknown error");
    }
    return r.ok;
  };
  const closeOut = async () => { if (await deliver(CLOSING_MSG)) await noteAiReply(conv.id); await escalateConversation(conv.id); };

  // The cap applies to comment-triggered AI only; direct DMs are uncapped.
  if (commentId && conv.aiReplyCount >= AI_REPLY_CAP) { await closeOut(); return; }

  // DM replies: show a "typing…" indicator while the model composes (comment
  // replies post publicly, so no DM typing there).
  if (!commentId) await sendTypingOn(creds, conv.phone);

  const history = await getConvHistory(conv.id, 20);
  // On DMs where we still have no phone for this IG lead, let the AI ask for it once.
  const askPhone = !commentId && !conv.leadPhone;
  // Conversation pin / flow-stamped KB tag → this IG account's persona +
  // allocated KB → global (used to hardcode a null KB scope and skip the pin).
  // The plan carries the agent and topic: an AI audience rule's, else the
  // conversation pin / flow-stamped tag → this account's → global.
  const r = await generateReply(history.map(h => ({ role: h.role, body: h.body.replace(/^\[comment\] /, ""), mediaUrl: h.mediaUrl, mediaType: h.mediaType })), conv.phone, plan.agentId, plan.kbTag, askPhone, "instagram");
  if (!r.reply || r.escalate) { await closeOut(); return; }

  // First answer in this DM: one line saying it's an AI (aidisclosure.ts).
  // Not on public comment replies: a second public comment would be noise.
  if (!commentId) await discloseBeforeFirstAnswer(conv, userText, async line => ({ ok: await deliver(line) }));
  if (!(await deliver(r.reply))) return;
  const replyBody = r.reply;
  // Tag comment replies so Live Chat shows them as comment replies, not DMs.
  await appendConvMessage({ conversationId: conv.id, role: "assistant", body: commentId ? `[comment] ${replyBody}` : replyBody, source: "bot", channelId: channel.id });
  await touchOutbound(conv.id, replyBody);   // AI handled it → clear "awaiting your reply"
  await noteAiReply(conv.id);
  if (deferredToTeam(r)) await escalateConversation(conv.id);   // the reply said the team would confirm — tell them
  if (!commentId) after(() => syncIgToLsq(channel, conv, replyBody, "outbound", "bot"));   // DM AI replies → LeadSquared
  if (commentId) await incAiReplies(conv.id, conv.aiReplyCount);
}

// Comment → ManyChat-style automation. Matches the comment against the saved
// rules (per-post + keyword), then sends ONE private DM (the comment is the
// opt-in; Meta allows a single private reply per comment) with an optional link
// button, plus an optional public reply. Most comments match nothing → no DM.
async function handleComment(channel: Channel, value: Record<string, unknown>) {
  const commentId = String(value.id ?? "");
  const text = String(value.text ?? "");
  const from = (value.from as Record<string, unknown>) ?? {};
  const fromId = String(from.id ?? "");
  // Comment webhooks DO carry the commenter's @username — use it directly so the
  // inbox shows the handle, not the raw IGSID (the Profile API can't resolve a
  // commenter who never opened a DM).
  const fromUsername = String(from.username ?? "");
  const mediaId = String((value.media as Record<string, unknown>)?.id ?? "") || null;
  if (!commentId || !text) return;
  if (fromId && channel.igUserId && fromId === channel.igUserId) return;   // never reply to ourselves

  const rule = await matchCommentRule(text, mediaId, channel.id);

  // No fixed rule matched → let the AI answer the comment contextually (public
  // reply + DM), capped + escalating to a human after AI_REPLY_CAP replies.
  if (!rule) {
    if (!(await claimComment(commentId, null))) return;
    // Prefer the @username carried in the comment payload; fall back to the
    // Profile API (works only if they've also DMed) for name + avatar.
    const handle = fromUsername ? `@${fromUsername}` : "";
    let conv = await getOrCreateConversation(fromId, handle, channel.id, "instagram");
    if (!conv.name || !conv.avatarUrl) {
      const prof = await getIgProfile(credsOf(channel), fromId);
      const display = handle || (prof.username ? `@${prof.username}` : prof.name);
      if (display && display !== conv.name) conv = await getOrCreateConversation(fromId, display, channel.id, "instagram");
      if (prof.profilePic && !conv.avatarUrl) await setConversationAvatar(conv.id, prof.profilePic).catch(() => undefined);
    }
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
  const handle = fromUsername ? `@${fromUsername}` : "";
  let conv = await getOrCreateConversation(fromId, handle, channel.id, "instagram");
  if (!conv.name || !conv.avatarUrl) {
    const prof = await getIgProfile(credsOf(channel), fromId);
    const display = handle || (prof.username ? `@${prof.username}` : prof.name);
    if (display && display !== conv.name) conv = await getOrCreateConversation(fromId, display, channel.id, "instagram");
    if (prof.profilePic && !conv.avatarUrl) await setConversationAvatar(conv.id, prof.profilePic).catch(() => undefined);
  }
  await setConversationComment(conv.id, true);
  await appendConvMessage({ conversationId: conv.id, role: "user", body: `[comment] ${text}`, source: "inbound", channelId: channel.id });
  await touchInbound(conv.id, `[comment] ${text}`);

  const creds = credsOf(channel);
  let sent;
  let sentBody: string;
  if (rule.requireFollow && (await getFollowStatus(creds, fromId)) !== true) {
    // Not a confirmed follower → send the follow prompt and hold the reward.
    sentBody = followPromptText(rule);
    sent = await sendPrivateReply(creds, commentId, sentBody, await followButtons(channel, rule));
    if (sent.ok) await setFollowGate(fromId, rule.id, channel.id);
  } else {
    // Already following (or no gate) → deliver the reward now.
    sentBody = rule.dmMessage;
    sent = await sendPrivateReply(creds, commentId, sentBody, rewardButtons(rule));
  }
  if (!sent.ok) { console.warn("[ig webhook] comment DM blocked:", sent.blockedBy, sent.error); return; }

  await appendConvMessage({ conversationId: conv.id, role: "assistant", body: sentBody, source: "bot", channelId: channel.id });
  await touchOutbound(conv.id, sentBody);
  await bumpRuleMatch(rule.id, rule.matchCount);
  if (rule.publicReply) {
    await replyToComment(creds, commentId, rule.publicReply).catch(e => console.error("[ig webhook] public reply", e));
  }
}

// Postback button taps (e.g. "I've followed ✅") arrive as messaging events.
async function handlePostback(channel: Channel, ev: Record<string, unknown>) {
  const senderId = String((ev.sender as Record<string, unknown>)?.id ?? "");
  const payload = String((ev.postback as Record<string, unknown>)?.payload ?? "");
  if (!senderId) return;
  if (payload.startsWith("FOLLOWCHK:")) {
    await resolveFollowGate(channel, senderId, payload.slice("FOLLOWCHK:".length));
  }
}

// Re-check follow and either deliver the held reward or re-prompt. When Meta
// can't verify the follow (null, pre-App-Review), we trust the user's tap so
// genuine followers aren't blocked.
async function resolveFollowGate(channel: Channel, igsid: string, ruleId: string) {
  const rule = await getCommentRule(ruleId);
  if (!rule) { await clearFollowGate(igsid); return; }
  const creds = credsOf(channel);
  const follows = await getFollowStatus(creds, igsid);
  const now = new Date().toISOString();
  if (follows === false) {
    // Still clearly not following → nudge again with the same buttons.
    await sendIgButtons(creds, igsid, "I don't see a follow yet 👀 — tap Visit profile, hit Follow, then tap “I've followed”.", await followButtons(channel, rule), { lastInboundAt: now });
    return;
  }
  // Confirmed follower (or unverifiable) → deliver the reward, close the gate.
  const buttons = rewardButtons(rule);
  const sent = buttons.length
    ? await sendIgButtons(creds, igsid, rule.dmMessage, buttons, { lastInboundAt: now })
    : await sendIgMessage(creds, igsid, rule.dmMessage, { lastInboundAt: now });
  if (sent.ok) { await clearFollowGate(igsid); await bumpRuleMatch(rule.id, rule.matchCount); }
  else console.warn("[ig webhook] reward blocked:", sent.blockedBy, sent.error);
}

// Reward link button (empty when the rule has no link).
function rewardButtons(rule: IgCommentRule): IgButton[] {
  return rule.buttonUrl ? [{ type: "web_url", url: rule.buttonUrl, title: (rule.buttonLabel || "Open link").slice(0, 20) }] : [];
}

function followPromptText(rule: IgCommentRule): string {
  return rule.followPrompt?.trim() || "Almost there! Follow us first, then tap “I've followed” to get your link 🎁";
}

// Follow prompt buttons: Visit profile (to the business' IG) + a postback to
// re-check the follow. The profile link is resolved from the business username.
async function followButtons(channel: Channel, rule: IgCommentRule): Promise<IgButton[]> {
  const buttons: IgButton[] = [];
  const me = await getIgProfile(credsOf(channel), channel.igUserId ?? "");
  if (me.username) buttons.push({ type: "web_url", url: `https://instagram.com/${me.username}`, title: "Visit profile" });
  buttons.push({ type: "postback", title: "I've followed ✅", payload: `FOLLOWCHK:${rule.id}` });
  return buttons;
}

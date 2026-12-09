import { broadcastMessagesFor, mergeTimeline, fillTemplatePlaceholders, deliveryFor } from "@/lib/convbroadcasts";
export const maxDuration = 60;   // the "suggest" action runs an LLM call — must outlast the default
import { aiChannel } from "@/lib/entitlements";
import { NextResponse, after } from "next/server";
import {
  getConversation, getConvHistory, appendConvMessage, touchOutbound,
  setConversationStatus, setBotEnabled, setConvLabels, assignConversation,
  setConversationAgent, markConversationRead, getContactByPhone,
  getOwnerHistory, reassignConversationChannel, inboundWindowEvidence, type ConvStatus,
} from "@/lib/store";
import { chooseReplyNumber, withinWindow, WINDOW_MS } from "@/lib/wawindow";
import { generateReply } from "@/lib/llm";
import { sendText, sendButtons, sendTemplateSingle, sendMedia, sendReaction, renderTemplateBody } from "@/lib/whatsapp";
import { sendIgMessage, sendIgQuickReplies, sendIgMedia } from "@/lib/instagram";
import { sendFbMessage, sendFbQuickReplies, sendFbMedia } from "@/lib/messenger";
import { credsFor, getChannel, effectiveAgentId, effectiveKbTag } from "@/lib/channels";
import { pushWaActivity, pushIgActivity, phoneFromAttributes, getLeadIdByPhone, updateLeadStage } from "@/lib/leadsquared";
import { getCannedTemplates, resolveCannedParams } from "@/lib/canned";
import { currentUser } from "@/lib/auth";
import { visibleChannelIds, canSeeConversation, asTeam } from "@/lib/teams";
import { listChannels } from "@/lib/channels";
import { resolveTeamTarget, syncOwnerFromCrm } from "@/lib/handover";
import { logActivity } from "@/lib/team";
import { contactIdForPhone, batchesForContact, addBatchMembers, removeBatchMembers, getBatch } from "@/lib/audience";
import { scoped } from "@/lib/routescope";
import { historyWithArchive } from "@/lib/messagearchive";
import { errorBody } from "@/lib/plainerror";

export const dynamic = "force-dynamic";

/**
 * May we send free-form from this chat's own number right now?
 *
 * Meta's window is per NUMBER; this conversation's `last_inbound_at` is one
 * column for the whole thread, and the reply goes out from `channel_id`. The
 * RNR plan makes those two disagree on every drip reply — the lead writes to
 * the central number, the chat is owned by a counsellor's line — so the
 * question is asked per number. See wawindow.ts.
 *
 * Returns null when the send may proceed, or the response to return instead.
 */
async function windowBlock(
  conv: { id: string; channelId?: string | null; lastInboundAt?: string | null },
  what: string,
): Promise<NextResponse | null> {
  const r = await pickSendNumber(conv, null, what);
  return "block" in r ? r.block : null;
}

/**
 * The number a free-form WhatsApp send goes from, or the refusal to return.
 *
 * `requested` is the agent's "Reply from <number> instead" pick (body
 * `fromChannelId`). chooseReplyNumber allows it only when this chat's own
 * inbounds show the lead wrote to that number inside the window, and the
 * number must still be one of THIS business's connected numbers — a pick that
 * resolves to nothing is refused rather than falling back to the env number.
 * The lead's owner (conv.channel_id) is never changed here.
 */
async function pickSendNumber(
  conv: { id: string; channelId?: string | null; lastInboundAt?: string | null },
  requested: string | null | undefined,
  what: string,
): Promise<{ block: NextResponse } | { sendFrom: string | null; channel: Awaited<ReturnType<typeof credsFor>> }> {
  const since = new Date(Date.now() - WINDOW_MS).toISOString();
  const ev = await inboundWindowEvidence(conv.id, since).catch(() => ({ openChannelIds: [], untaggedInWindow: 0 }));
  const choice = chooseReplyNumber(conv.channelId ?? null, requested, { ...ev, conversationOpen: withinWindow(conv.lastInboundAt ?? null) });
  if (!choice.ok) {
    const v = choice.verdict;
    // The generic wording still reads best when nothing is open anywhere; when
    // the lead HAS just written, saying so — and saying where — is the whole
    // point, because "outside the 24-hour window" under a four-minute-old
    // reply reads as a bug rather than as a routing problem.
    const msg = v.openElsewhere.length || requested
      ? v.reason
      : `Outside WhatsApp's 24-hour window — the customer must message again before you can ${what}, or send an approved template.`;
    // Names for the "Reply from <number> instead" button. Only numbers this
    // business still has connected (getChannel is business-scoped) are offered.
    const named = await Promise.all(v.openElsewhere.map(async cid => {
      const ch = await getChannel(cid).catch(() => null);
      return ch ? { id: ch.id, name: ch.name || "the number they wrote to" } : null;
    }));
    const openElsewhereNumbers = named.filter((n): n is { id: string; name: string } => !!n);
    return { block: NextResponse.json({ ...errorBody(msg), openElsewhere: v.openElsewhere, openElsewhereNumbers }, { status: 409 }) };
  }
  if (choice.channelId && choice.channelId !== (conv.channelId ?? null)) {
    const ch = await getChannel(choice.channelId).catch(() => null);
    if (!ch) {
      return { block: NextResponse.json({ ...errorBody("That number is no longer connected — reply from this chat's own number, or send an approved template.") }, { status: 409 }) };
    }
    return { sendFrom: ch.id, channel: ch };
  }
  return { sendFrom: conv.channelId ?? null, channel: await credsFor(conv.channelId) };
}

// GET — one conversation + its full message thread.
export const GET = scoped(async (req: Request, { params }: { params: Promise<{ id: string }> }) => {
  const { id } = await params;
  // ?peek=1 — Live Chat loading a chat ahead of the click (hovering it in the
  // list). Same data, but it must not count as the agent having read it.
  const peek = new URL(req.url).searchParams.get("peek") === "1";
  try {
    const conversation = await getConversation(id);
    if (!conversation) return NextResponse.json({ error: "Not found" }, { status: 404 });
    // Team scope (0073). Filtering the inbox list is not enforcement — without
    // this a member could open any chat by guessing its id.
    if (!canSeeConversation(await visibleChannelIds(await currentUser()), conversation.channelId ?? null)) {
      return NextResponse.json({ error: "That chat belongs to another team" }, { status: 403 });
    }
    // Everything below depends only on the conversation, so it all starts at
    // once. Run one after another it took 3–5 s to open a chat (9 Dec 2026):
    // each step is a database round trip, and there are about a dozen.
    const [history, broadcasts, ownerHistory, contactId] = await Promise.all([
      historyWithArchive(id, 200),
      // The broadcasts and automatic messages this lead received, in place, so a
      // reply can be read against the message it answers (convbroadcasts.ts).
      // Best-effort: they must never stop a chat from opening.
      broadcastMessagesFor(conversation.phone, conversation.name).catch(() => []),
      // Ownership trail — where the lead came from and who has had it since.
      getOwnerHistory(id),
      // Which broadcast batches this lead is in, so an agent can put a live chat
      // straight into one. Best-effort: a missing contact row or the batch tables
      // not yet migrated must not break opening a conversation.
      contactIdForPhone(conversation.phone).catch(() => null),
    ]);
    // Meta's delivery report on the messages sent outside a campaign (RNR,
    // drips, replies), so one Meta refused reads "Not delivered", not "sent".
    const [messages, batches] = await Promise.all([
      fillTemplatePlaceholders(mergeTimeline(history, broadcasts)).then(m => deliveryFor(m)),
      contactId ? batchesForContact(contactId).catch(() => []) : Promise.resolve([]),
    ]);
    // Opening the chat marks it read (clears the "awaiting your reply" flag).
    if (conversation.needsReply && !peek) { await markConversationRead(id); conversation.needsReply = false; }
    return NextResponse.json({ conversation, messages, ownerHistory, contactId, batches });
  } catch (err) {
    return NextResponse.json(errorBody(err), { status: 500 });
  }
});

// POST — agent actions on a conversation.
//   { action: "reply", body, buttons? }  → manual reply; ≤3 quick-reply buttons optional
//   { action: "status", status }         → active | paused | escalated
//   { action: "bot", enabled }           → toggle the per-conversation bot
export const POST = scoped(async (req: Request, { params }: { params: Promise<{ id: string }> }) => {
  const { id } = await params;
  let body: { action?: string; body?: string; buttons?: string[]; status?: ConvStatus; enabled?: boolean; labels?: string[]; assignedTo?: string | null; agentId?: string | null; templateName?: string; languageCode?: string; bodyParams?: string[]; preview?: string; url?: string; kind?: "image" | "video" | "document"; mediaType?: string; caption?: string; cannedId?: string; targetMessageId?: string; emoji?: string; channelId?: string; fromChannelId?: string; reason?: string; batchId?: string; team?: string };
  try { body = await req.json(); } catch { return NextResponse.json({ error: "Invalid JSON" }, { status: 400 }); }

  const conv = await getConversation(id);
  if (!conv) return NextResponse.json({ error: "Not found" }, { status: 404 });
  // Every action below — replying, sending media, reassigning, changing status —
  // is gated on the same scope as GET, so a member cannot act on another team's
  // chat even if they never see it listed.
  const actor = await currentUser();
  const allowedChannels = await visibleChannelIds(actor);
  if (!canSeeConversation(allowedChannels, conv.channelId ?? null)) {
    return NextResponse.json({ error: "That chat belongs to another team" }, { status: 403 });
  }

  try {
    // Agent-assist: draft a KB-grounded reply for the agent to review/edit — NOT
    // sent. Same pipeline the live bot uses (RAG + persona), so the suggestion
    // reflects exactly what the bot would say. Returns "" when there's nothing
    // grounded to offer (the UI then tells the agent to type their own).
    if (body.action === "suggest") {
      const history = await getConvHistory(id, 20);
      // Same resolution as the live bot (conversation pin → channel default →
      // global) so the draft matches what the bot itself would have said.
      const suggestCh = conv.channelId ? await getChannel(conv.channelId) : null;
      const r = await generateReply(history.map(h => ({ role: h.role, body: h.body, mediaUrl: h.mediaUrl, mediaType: h.mediaType })), conv.phone, effectiveAgentId(conv, await aiChannel(suggestCh)), effectiveKbTag(conv, await aiChannel(suggestCh)), false, conv.platform);
      return NextResponse.json({ suggestion: r.reply ?? "", escalate: r.escalate });
    }
    if (body.action === "reply") {
      const text = (body.body ?? "").trim();
      if (!text) return NextResponse.json({ error: "body required" }, { status: 400 });
      const buttons = (body.buttons ?? []).map(b => b.trim()).filter(Boolean).slice(0, 3);
      const logged = buttons.length > 0 ? `${text}\n[buttons: ${buttons.join(" | ")}]` : text;

      // Route by platform — an Instagram chat MUST go out via the IG API, not
      // WhatsApp (otherwise the message is logged but never reaches the user).
      let messageId: string | undefined;
      // The number it really went from — the chat's own, unless the agent chose
      // "Reply from <number> instead" (WhatsApp only, checked in pickSendNumber).
      let sendFrom: string | null = conv.channelId ?? null;
      if (conv.platform === "instagram") {
        const ch = conv.channelId ? await getChannel(conv.channelId) : null;
        if (!ch?.igUserId || !ch?.token) return NextResponse.json({ error: "Instagram account not connected for this chat" }, { status: 502 });
        const creds = { igUserId: ch.igUserId, token: ch.token };
        const sent = buttons.length > 0
          ? await sendIgQuickReplies(creds, conv.phone, text, buttons.map((title, i) => ({ title, payload: `btn_${i + 1}` })), { lastInboundAt: conv.lastInboundAt })
          : await sendIgMessage(creds, conv.phone, text, { lastInboundAt: conv.lastInboundAt });
        if (!sent.ok) return NextResponse.json({ ...errorBody(sent.error || (sent.blockedBy === "window" ? "Outside the 24-hour window — the user must message again first." : "Instagram send failed")) }, { status: 502 });
        messageId = sent.messageId;
        // Mirror to LeadSquared by a known phone (shared in chat) or @handle.
        // after(), not a bare `void` — see the note on the WhatsApp pushes below.
        after(async () => {
          const handle = conv.name && conv.name.startsWith("@") ? conv.name : null;
          const phone = conv.leadPhone || phoneFromAttributes((await getContactByPhone(conv.phone).catch(() => null))?.attributes);
          if (phone || handle) await pushIgActivity({ igUserId: conv.phone, handle, phone, direction: "outbound", body: logged, via: "agent" });
        });
      } else if (conv.platform === "messenger") {
        const ch = conv.channelId ? await getChannel(conv.channelId) : null;
        if (!ch?.pageId || !ch?.token) return NextResponse.json({ error: "Facebook Page not connected for this chat" }, { status: 502 });
        const creds = { pageId: ch.pageId, token: ch.token };
        const sent = buttons.length > 0
          ? await sendFbQuickReplies(creds, conv.phone, text, buttons.map((title, i) => ({ title, payload: `btn_${i + 1}` })), { lastInboundAt: conv.lastInboundAt })
          : await sendFbMessage(creds, conv.phone, text, { lastInboundAt: conv.lastInboundAt });
        if (!sent.ok) return NextResponse.json({ ...errorBody(sent.error || (sent.blockedBy === "window" ? "Outside the 24-hour window — the user must message again first." : "Messenger send failed")) }, { status: 502 });
        messageId = sent.messageId;
      } else if (conv.platform === "webchat") {
        // No send API — the visitor's widget polls /api/widget/poll and shows the
        // agent reply on its next tick. Just log it below (messageId stays unset).
        messageId = undefined;
      } else {
        // WhatsApp free-form is only allowed inside Meta's 24-hour window. The
        // AI always replies instantly (in-window); an agent replying later can
        // fall outside it, so give a clear reason instead of a cryptic Meta error.
        const pick = await pickSendNumber(conv, body.fromChannelId, "reply");
        if ("block" in pick) return pick.block;
        const channel = pick.channel;    // the chat's own number, or the open one the agent chose
        sendFrom = pick.sendFrom;
        const sent = buttons.length > 0
          ? await sendButtons(conv.phone, text, buttons.map((title, i) => ({ id: `btn_${i + 1}`, title })), channel)
          : await sendText(conv.phone, text, channel);
        if (sent.error) return NextResponse.json({ ...errorBody(sent.error) }, { status: 502 });
        messageId = sent.id;
        // after(), NOT a bare `void`: an un-awaited promise is dropped when the
        // serverless instance freezes on response, so an agent reply reached the
        // customer and Live Chat but intermittently never reached LeadSquared.
        after(() => pushWaActivity({ phone: conv.phone, direction: "outbound", body: logged, via: "agent" }));
      }
      await appendConvMessage({ conversationId: id, role: "assistant", body: logged, metaId: messageId, source: "agent", channelId: sendFrom });
      await touchOutbound(id, logged);
      // A human has stepped in → pause the bot for this chat so it doesn't reply
      // over the agent. (Escalated chats now keep the bot on until this happens.)
      // The agent can re-enable any time with "Turn bot on".
      if (conv.botEnabled) await setBotEnabled(id, false);
      logActivity(await currentUser(), "inbox.reply", `to ${conv.phone}: ${text.slice(0, 80)}`);
      return NextResponse.json({ success: true, messageId });
    }
    // Tap-react on a message in the thread — WhatsApp only (IG/Messenger/web
    // chat have no reaction API path today).
    if (body.action === "react") {
      const targetMessageId = (body.targetMessageId ?? "").trim();
      const emoji = typeof body.emoji === "string" ? body.emoji : "";
      if (!targetMessageId) return NextResponse.json({ error: "targetMessageId required" }, { status: 400 });
      if (conv.platform === "instagram" || conv.platform === "messenger" || conv.platform === "webchat") {
        return NextResponse.json({ error: "Reactions aren't supported on this channel yet" }, { status: 400 });
      }
      const reactBlocked = await windowBlock(conv, "react");
      if (reactBlocked) return reactBlocked;
      const channel = await credsFor(conv.channelId);
      const sent = await sendReaction(conv.phone, targetMessageId, emoji, channel);
      if (sent.error) return NextResponse.json({ ...errorBody(sent.error) }, { status: 502 });
      await appendConvMessage({ conversationId: id, role: "assistant", body: emoji || "(removed a reaction)", metaId: sent.id, source: "agent", channelId: conv.channelId ?? null });
      await touchOutbound(id, emoji || "(removed a reaction)");
      return NextResponse.json({ success: true });
    }
    if (body.action === "media") {
      // Agent sends a photo / video / file to the customer. The clip was already
      // uploaded to public storage (via /api/upload); we just relay the URL.
      const url = (body.url ?? "").trim();
      const kind = body.kind;
      if (!url || (kind !== "image" && kind !== "video" && kind !== "document")) {
        return NextResponse.json({ error: "url and a valid kind (image|video|document) are required" }, { status: 400 });
      }
      const caption = (body.caption ?? "").trim();
      const mediaType = (body.mediaType ?? "").trim() || (kind === "image" ? "image/*" : kind === "video" ? "video/*" : "application/octet-stream");
      const logged = caption || `[${kind}]`;

      let messageId: string | undefined;
      let sendFrom: string | null = conv.channelId ?? null;
      if (conv.platform === "instagram") {
        const ch = conv.channelId ? await getChannel(conv.channelId) : null;
        if (!ch?.igUserId || !ch?.token) return NextResponse.json({ error: "Instagram account not connected for this chat" }, { status: 502 });
        if (kind === "document") return NextResponse.json({ error: "Instagram supports photos and videos only — paste the file link as a message instead." }, { status: 400 });
        const creds = { igUserId: ch.igUserId, token: ch.token };
        const sent = await sendIgMedia(creds, conv.phone, kind, url, { lastInboundAt: conv.lastInboundAt });
        if (!sent.ok) return NextResponse.json({ ...errorBody(sent.error || (sent.blockedBy === "window" ? "Outside the 24-hour window — the user must message again first." : "Instagram send failed")) }, { status: 502 });
        messageId = sent.messageId;
        // IG attachments carry no caption — send any caption as a follow-up text.
        if (caption) await sendIgMessage(creds, conv.phone, caption, { lastInboundAt: conv.lastInboundAt }).catch(() => undefined);
      } else if (conv.platform === "messenger") {
        const ch = conv.channelId ? await getChannel(conv.channelId) : null;
        if (!ch?.pageId || !ch?.token) return NextResponse.json({ error: "Facebook Page not connected for this chat" }, { status: 502 });
        if (kind === "document") return NextResponse.json({ error: "Messenger supports photos and videos only — paste the file link as a message instead." }, { status: 400 });
        const creds = { pageId: ch.pageId, token: ch.token };
        const sent = await sendFbMedia(creds, conv.phone, kind, url, { lastInboundAt: conv.lastInboundAt });
        if (!sent.ok) return NextResponse.json({ ...errorBody(sent.error || (sent.blockedBy === "window" ? "Outside the 24-hour window — the user must message again first." : "Messenger send failed")) }, { status: 502 });
        messageId = sent.messageId;
        // Messenger attachments carry no caption — send any caption as a follow-up text.
        if (caption) await sendFbMessage(creds, conv.phone, caption, { lastInboundAt: conv.lastInboundAt }).catch(() => undefined);
      } else if (conv.platform === "webchat") {
        return NextResponse.json({ error: "The web-chat widget shows text only — paste a link instead of sending a file." }, { status: 400 });
      } else {
        const pick = await pickSendNumber(conv, body.fromChannelId, "send media");
        if ("block" in pick) return pick.block;
        const channel = pick.channel;
        sendFrom = pick.sendFrom;
        const sent = await sendMedia(conv.phone, kind, url, caption || undefined, channel);
        if (sent.error) return NextResponse.json({ ...errorBody(sent.error) }, { status: 502 });
        messageId = sent.id;
        after(() => pushWaActivity({ phone: conv.phone, direction: "outbound", body: logged, via: "agent" }));
      }
      await appendConvMessage({ conversationId: id, role: "assistant", body: logged, metaId: messageId, source: "agent", channelId: sendFrom, mediaUrl: url, mediaType });
      await touchOutbound(id, caption || `[${kind} sent]`);
      logActivity(await currentUser(), "inbox.media", `${kind} to ${conv.phone}`);
      return NextResponse.json({ success: true, messageId });
    }
    if (body.action === "template") {
      // Approved templates are the ONLY message type allowed OUTSIDE the 24h
      // window — the supported way to re-open a closed conversation. Meta bills
      // this as a business-initiated conversation. WhatsApp only (IG has none).
      if (conv.platform !== "whatsapp") return NextResponse.json({ error: "Templates are WhatsApp-only — on this channel the user must message again first." }, { status: 400 });
      const templateName = (body.templateName ?? "").trim();
      if (!templateName) return NextResponse.json({ error: "templateName required" }, { status: 400 });
      const languageCode = (body.languageCode ?? "en_US").trim() || "en_US";
      const bodyParams = (body.bodyParams ?? []).map(p => String(p ?? ""));
      const channel = await credsFor(conv.channelId);
      const sent = await sendTemplateSingle(conv.phone, templateName, languageCode, bodyParams, channel);
      if (sent.error) return NextResponse.json({ ...errorBody(sent.error) }, { status: 502 });
      // Show the resolved text in the thread when the UI supplies a preview,
      // else fall back to the template name.
      const logged = (body.preview ?? "").trim() || `[template: ${templateName}]`;
      after(() => pushWaActivity({ phone: conv.phone, direction: "outbound", body: logged, via: "agent" }));
      await appendConvMessage({ conversationId: id, role: "assistant", body: logged, metaId: sent.id, source: "agent", channelId: conv.channelId ?? null });
      await touchOutbound(id, logged);
      logActivity(await currentUser(), "inbox.template", `to ${conv.phone}: ${templateName}`);
      return NextResponse.json({ success: true, messageId: sent.id });
    }
    // Canned template: one-click RNR / post-call follow-up. Fills {counselor}/
    // {name}/{attr} tokens, sends the approved template from the chat's number,
    // logs to the LSQ timeline (success AND failure), and optionally moves the
    // LSQ lead stage (e.g. RNR).
    if (body.action === "canned" && body.cannedId) {
      if (conv.platform !== "whatsapp") return NextResponse.json({ error: "Canned templates are WhatsApp-only." }, { status: 400 });
      const canned = (await getCannedTemplates()).find(c => c.id === body.cannedId);
      if (!canned) return NextResponse.json({ error: "Canned template not found" }, { status: 404 });
      const user = await currentUser();
      const contact = await getContactByPhone(conv.phone).catch(() => null);
      // Built-ins go LAST so a contact attribute literally named "name"/"counselor"
      // can't shadow the documented tokens.
      const tokens = { ...(contact?.attributes ?? {}), agent: user?.name || "", counselor: user?.name || "", name: contact?.name || conv.name || "" };
      const params = resolveCannedParams(canned.params, tokens);
      // Meta rejects empty body params — fail with a message the counselor can act
      // on instead of a cryptic Graph error.
      const emptyAt = params.findIndex(p => !p);
      if (emptyAt >= 0) {
        return NextResponse.json({ error: `"${canned.label}" can't send: {{${emptyAt + 1}}} is empty (configured as "${canned.params[emptyAt]}"). Fill that contact attribute or edit the canned template in Settings.` }, { status: 400 });
      }
      const channel = await credsFor(conv.channelId);
      const sent = await sendTemplateSingle(conv.phone, canned.templateName, canned.language, params, channel, canned.headerImageUrl);
      if (sent.error) {
        after(() => pushWaActivity({ phone: conv.phone, direction: "outbound", body: `⚠ "${canned.label}" template not sent: ${sent.error}`, via: "agent" }));
        return NextResponse.json({ ...errorBody(sent.error) }, { status: 502 });
      }
      // Show the message the lead received. params are resolved above; a
      // render miss falls back to the canned button's label in brackets.
      const rendered = await renderTemplateBody(canned.templateName, canned.language, params, channel);
      const logged = rendered ?? `[${canned.label}]`;
      await appendConvMessage({ conversationId: id, role: "assistant", body: logged, metaId: sent.id, source: "agent", channelId: conv.channelId ?? null });
      await touchOutbound(id, logged);
      after(() => pushWaActivity({ phone: conv.phone, direction: "outbound", body: `Sent "${canned.label}"`, via: "agent" }));
      // Stage change is best-effort but never silent: the response + audit log
      // say whether the CRM actually moved.
      let stageSet = false;
      if (canned.stage) {
        const leadId = await getLeadIdByPhone(conv.phone).catch(() => null);
        if (leadId) stageSet = await updateLeadStage(leadId, canned.stage).catch(() => false);
      }
      logActivity(user, "inbox.canned", `${canned.label} to ${conv.phone}${canned.stage ? ` · stage→${canned.stage}${stageSet ? "" : " (CRM update FAILED)"}` : ""}`);
      return NextResponse.json({ success: true, messageId: sent.id, ...(canned.stage ? { stageUpdated: stageSet } : {}) });
    }
    if (body.action === "status" && body.status) {
      await setConversationStatus(id, body.status);
      return NextResponse.json({ success: true });
    }
    if (body.action === "bot" && typeof body.enabled === "boolean") {
      await setBotEnabled(id, body.enabled);
      return NextResponse.json({ success: true });
    }
    if (body.action === "labels" && Array.isArray(body.labels)) {
      await setConvLabels(id, body.labels);
      return NextResponse.json({ success: true });
    }
    if (body.action === "assign") {
      await assignConversation(id, body.assignedTo ?? null);
      return NextResponse.json({ success: true });
    }
    // Hand the lead to another number/counselor. Ownership is otherwise sticky
    // (see getOrCreateConversation) — this is the only thing that moves it, so
    // it's explicit, attributed and logged to the ownership trail.
    // Add / remove this lead from a batch. Lives on the conversation route
    // rather than the batches one because it is conversation-centric: the agent
    // has a chat open, not a contact id, and the "no contact row" case needs an
    // answer a person can act on.
    if (body.action === "addToBatch" || body.action === "removeFromBatch") {
      const batchId = (body.batchId ?? "").trim();
      if (!batchId) return NextResponse.json({ error: "batchId required" }, { status: 400 });
      const contactId = await contactIdForPhone(conv.phone);
      if (!contactId) {
        return NextResponse.json({
          error: "This chat has no contact record yet, so it can't join a batch. Add them under Contacts first.",
        }, { status: 400 });
      }
      const batch = await getBatch(batchId);
      if (!batch) return NextResponse.json({ error: "That batch no longer exists" }, { status: 400 });
      if (batch.kind !== "static") {
        return NextResponse.json({ error: `"${batch.name}" is a live filter — people can't be added to it one by one.` }, { status: 400 });
      }
      const who = await currentUser();
      const actor = who?.name || who?.email || "admin";
      if (body.action === "addToBatch") {
        const added = await addBatchMembers(batchId, [contactId], actor);
        logActivity(who, "batch.addFromChat", `${conv.name || conv.phone} → ${batch.name}`);
        return NextResponse.json({ success: true, added, alreadyIn: added === 0 });
      }
      await removeBatchMembers(batchId, [contactId]);
      logActivity(who, "batch.removeFromChat", `${conv.name || conv.phone} ✕ ${batch.name}`);
      return NextResponse.json({ success: true });
    }

    if (body.action === "reassignChannel") {
      const channelId = (body.channelId ?? "").trim();
      if (!channelId) return NextResponse.json({ error: "channelId required" }, { status: 400 });
      const target = await getChannel(channelId);
      if (!target) return NextResponse.json({ error: "That number is no longer available" }, { status: 400 });
      if (channelId === conv.channelId) return NextResponse.json({ success: true });   // already the owner — no-op
      const who = await currentUser();
      await reassignConversationChannel(id, channelId, who?.name || who?.email || "admin", body.reason ?? null);
      logActivity(who, "conversation.reassign", `${conv.name || conv.phone} → ${target.name}`);
      // Handing a lead to the next phase is exactly what reassign is for, so the
      // TARGET number is deliberately not scope-checked. The consequence is that
      // the chat may now sit outside the sender's own team — tell them, or it
      // reads as the conversation having vanished.
      const handedAway = !canSeeConversation(allowedChannels, channelId);
      return NextResponse.json({
        success: true,
        handedAway,
        ...(handedAway ? { notice: `Handed to ${target.name}. That number belongs to another team, so this chat has left your inbox.` } : {}),
      });
    }
    // Hand this lead on to the NEXT PHASE — the sales → ops push. Same
    // machinery as reassignChannel, but addressed by team instead of by number,
    // because that is how the funnel is actually described: a counsellor knows
    // the lead is converted, not which of ops' lines should carry it.
    //
    // Never guesses between a team's numbers. Several → 400 with the list, and
    // the UI asks; picking one at random would send the next reply from a line
    // the customer has never seen and burn a fresh 24-hour window.
    if (body.action === "handToTeam") {
      const team = asTeam(body.team);
      if (!team) return NextResponse.json({ error: "team required" }, { status: 400 });
      const channels = await listChannels();
      const picked = body.channelId?.trim();
      const r = resolveTeamTarget(team, channels, { channelId: conv.channelId, platform: conv.platform });
      if (!picked && r.error) {
        return NextResponse.json({ ...errorBody(r.error), choices: r.choices.map(c => ({ id: c.id, name: c.name })) }, { status: 400 });
      }
      const channelId = picked || r.channelId;
      if (!channelId) return NextResponse.json({ success: true, alreadyThere: true });   // already on that team's number
      const target = r.choices.find(c => c.id === channelId);
      if (!target) return NextResponse.json({ error: "That number isn't on that team." }, { status: 400 });
      const who = await currentUser();
      const actorName = who?.name || who?.email || "admin";
      await reassignConversationChannel(id, channelId, actorName, `Handed to ${team} by ${actorName}`);
      logActivity(who, "conversation.handToTeam", `${conv.name || conv.phone} → ${team} (${target.name})`);
      const handedAway = !canSeeConversation(allowedChannels, channelId);
      return NextResponse.json({
        success: true, channelId, handedAway,
        notice: handedAway
          ? `Handed to ${target.name}. That number belongs to another team, so this chat has left your inbox.`
          : `Handed to ${target.name}.`,
      });
    }

    // Pull LeadSquared's answer for who owns this lead and apply it now.
    // `force` because a person clicking this is asking for the CRM's current
    // answer, not for whatever changed since the last sweep.
    if (body.action === "syncCrmOwner") {
      const who = await currentUser();
      const out = await syncOwnerFromCrm(conv, { force: true, changedBy: who?.name || who?.email || "admin" });
      if (out.moved) logActivity(who, "conversation.crmOwnerSync", `${conv.name || conv.phone}: ${out.note}`);
      return NextResponse.json({ success: true, ...out });
    }

    if (body.action === "agent") {
      await setConversationAgent(id, body.agentId ?? null);
      return NextResponse.json({ success: true });
    }
    return NextResponse.json({ error: "Unknown action" }, { status: 400 });
  } catch (err) {
    return NextResponse.json(errorBody(err), { status: 500 });
  }
});

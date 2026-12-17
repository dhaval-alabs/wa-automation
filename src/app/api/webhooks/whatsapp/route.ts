// Generous budget: an inbound voice note does a synchronous Gemini transcription
// AND then an AI reply (in after()) — two sequential model calls that on a slow/
// overloaded moment can blow a 60s cap, killing the reply. (The cron is the
// backstop; this keeps the live reply landing in the first place.)
export const maxDuration = 180;
import { entitlementsFor } from "@/lib/entitlements";
import { NextResponse, after } from "next/server";
import { handleLeadResponse } from "@/lib/rnrhandoff";
import { alertCounsellorOnReply } from "@/lib/counsellorreply";
import { constEq, verifyMetaSignature } from "@/lib/apiauth";
import {
  updateLogByMessageId, messageLogged, sendLogged, claimWebhookEvent, releaseWebhookEvent, addOptout, removeOptout, optoutSet, upsertContacts,
  getOrCreateConversation, autoHandoverToCounselorLine, autoHandoverOnCounselorSend, appendConvMessage, touchInbound, touchOutbound, claimWelcome, setBotEnabled, setSetting, markNumberNotOnWhatsApp,
  setContactAttributes, addContactTag, landCapturedLead, hasNewerInbound, getContactByPhoneLoose,
} from "@/lib/store";
import { parseRef, stripRef, resolveRef, recordTouch, resolveSessionRef, markSessionRefMatched, invisibleRefShape, REF_RE, type SessionRef } from "@/lib/handlehub";
import { growthToolForOptIn, recordGrowthConversion } from "@/lib/growth";
import { enroll, matchKeywordSequence, hasActiveEnrollment } from "@/lib/sequences";
import { getOpenCart, checkoutCart } from "@/lib/commerce";
import { sendText, sendTypingIndicator, downloadMedia, WA_NOT_ON_WHATSAPP } from "@/lib/whatsapp";
import { transcribeAudio } from "@/lib/voice";
import { formAnswers, messageText } from "@/lib/wa-message";
import { uploadAudio, uploadMedia } from "@/lib/mediastore";
import { getChannelByPhoneNumberId, noAutomation, type Channel } from "@/lib/channels";
import { withTenantIfEnabled } from "@/lib/tenantcontext";
import { COMPANY_TENANT_ID } from "@/lib/tenant";
import { respondToConversation } from "@/lib/assistant";
import { aiReplyPlan, noteAudienceSkip, type AiReplyPlan } from "@/lib/aiaudienceplan";
import { recordRefProbe } from "@/lib/refprobe";
import { lsqAttributes, pushWaActivity, syncLeadProfile, syncLeadProfileOnce, extractPhone, waLeadAttribution, mergeAttribution, ATTRIBUTION_AT_ATTR, PPC_WA_LABEL } from "@/lib/leadsquared";
import { getWelcomeSetting, getAwaySetting, isOutsideWorkingHours, isAiEnabled } from "@/lib/messaging-settings";
import { loadMemory, saveMemory } from "@/lib/router/memory";
import { handleFlowMessage } from "@/lib/flowengine";
import { recordFormSubmitted } from "@/lib/formresponses";
import { resolveFlowIdForAd } from "@/lib/adflow";
import { revertDroppedNudge } from "@/lib/rnrdelivery";
import { utmAttributes, deriveOrigin } from "@/lib/attribution";
import { courseFromLabel } from "@/lib/leadtokens";
import { grantConsentFromReply, OPTIN_REPLY_RE } from "@/lib/audience";
import { emitOutbound, conversationEvent } from "@/lib/integrations/outbound";

const OPTOUT_RE = /^\s*(stop|unsubscribe|cancel|opt[\s-]?out)\s*$/i;
const OPTIN_RE = /^\s*(start|unstop|subscribe|opt[\s-]?in)\s*$/i;
const last10 = (p: string) => (p || "").replace(/\D/g, "").slice(-10);

// GET — Meta webhook verification handshake.
export async function GET(req: Request) {
  const url = new URL(req.url);
  const mode = url.searchParams.get("hub.mode");
  const token = url.searchParams.get("hub.verify_token");
  const challenge = url.searchParams.get("hub.challenge");
  if (mode === "subscribe" && constEq(token ?? "", process.env.META_WA_WEBHOOK_VERIFY_TOKEN)) {
    return new NextResponse(challenge ?? "", { status: 200 });
  }
  return new NextResponse("Forbidden", { status: 403 });
}

// Media kinds Meta delivers as a downloadable attachment id.
const MEDIA_TYPES = ["image", "video", "document", "sticker", "audio"] as const;

// Downloads an attachment from Meta and re-hosts it so Live Chat can show or
// play it. Used by BOTH the inbound path and the coexistence echo path — a
// counselor's photo or PDF sent from the WhatsApp Business App used to land as
// a bare "[image message]"/"[document message]" with no file behind it.
async function rehostMedia(m: Record<string, unknown>, channel?: Channel): Promise<{ url: string; mime: string } | null> {
  const type = m.type as string;
  if (!(MEDIA_TYPES as readonly string[]).includes(type)) return null;
  const mediaId = (m[type] as Record<string, unknown> | undefined)?.id as string | undefined;
  if (!mediaId) return null;
  const media = await downloadMedia(mediaId, channel);
  if (!media) {
    console.warn(JSON.stringify({ tag: "media_download_failed", type, mediaId: !!mediaId }));
    return null;
  }
  // Stored once per business, by content (mediastore.ts): the same brochure
  // echoed back 700 times is one stored file. The owner follows the same rule
  // as the rest of this webhook: the channel's business, else the company
  // (the env-configured number is not a wa_channels row).
  // Kept: both callers return early for a number with no channel row unless it
  // is the env number, so "no channel" here IS the company's env line.
  const tenantId = channel?.tenantId ?? COMPANY_TENANT_ID;
  const filename = (m[type] as Record<string, unknown> | undefined)?.filename as string | undefined;
  const url = type === "audio"
    ? await uploadAudio(media.data, media.mimeType, { tenantId })
    : await uploadMedia(media.data, media.mimeType, { tenantId, filename });
  return url ? { url, mime: media.mimeType } : null;
}

// Coexistence (WhatsApp Business App on the same number): messages a counselor
// sends from the PHONE APP arrive as webhook echoes (field smb_message_echoes)
// — our own Cloud API sends never echo, they only produce statuses. Log the
// echo into the conversation as an agent message and PAUSE the bot: a human is
// mid-conversation and the AI must not talk over them (same takeover rule as
// CRM sends). LSQ timeline gets it too, so counselor phone replies are visible
// in the CRM like every other message.
// ── Tenant scoping for inbound traffic ──────────────────────────────────────
//
// A webhook has no session, so nothing tells the database who this work belongs
// to. The number Meta delivered to does: the channel row carries tenant_id
// (phase 1), so one lookup here names the tenant for everything downstream.
//
// The lookup itself is deliberately UNSCOPED — it runs before any context
// exists, because you cannot scope the query that decides the scope. It is a
// bootstrap read, and the only cross-tenant one on this path.
//
// The tenant is then carried out of band rather than passed as a parameter:
// handleInboundScoped reaches roughly 45 write sites across 19 modules, and
// threading an argument through all of them (and their other callers) would be
// a far larger and more error-prone change than this wrapper.
//
// withTenantIfEnabled is a plain call-through until MINDBIRD_TENANT_DB=on, so
// this is inert on deploy and cannot drop a customer's message before anybody
// has chosen to switch enforcement on.
async function tenantForValue(value: Record<string, unknown>): Promise<string | null> {
  const phoneNumberId = ((value.metadata as Record<string, unknown>)?.phone_number_id as string) ?? "";
  if (!phoneNumberId) return null;
  const channel = await getChannelByPhoneNumberId(phoneNumberId);
  if (channel) return channel.tenantId;
  // No channel row: the env single-number setup, which is the company's own
  // line — and ONLY that. Any other number is not ours (the handlers drop it at
  // the shared-WABA guard), so it is nobody's, not the company's.
  return phoneNumberId === process.env.META_WA_PHONE_NUMBER_ID ? COMPANY_TENANT_ID : null;
}

async function handleInbound(value: Record<string, unknown>, m: Record<string, unknown>) {
  return withTenantIfEnabled(await tenantForValue(value), () => handleInboundScoped(value, m));
}

async function handleEcho(value: Record<string, unknown>, e: Record<string, unknown>) {
  return withTenantIfEnabled(await tenantForValue(value), () => handleEchoScoped(value, e));
}

async function handleEchoScoped(value: Record<string, unknown>, e: Record<string, unknown>) {
  const id = (e.id as string) || "";
  const to = ((e.to as string) || "").replace(/\D/g, "");
  if (!id || !to) return;
  // Our own sends must NEVER be treated as echoes (they'd re-log as agent
  // messages and pause the bot): conversation-path sends live in
  // wa_conv_messages, campaign-path sends in wa_send_log — check both.
  if (await messageLogged(id)) return;
  if (await sendLogged(id)) return;
  if (!(await claimWebhookEvent(`waecho:${id}`, { strict: true }))) return;    // retry/concurrent dedup
  const phoneNumberId = ((value.metadata as Record<string, unknown>)?.phone_number_id as string) ?? "";
  const channel = (await getChannelByPhoneNumberId(phoneNumberId)) ?? undefined;
  // Shared-WABA guard — same as inbound: never handle numbers we don't own.
  if (!channel && phoneNumberId && phoneNumberId !== process.env.META_WA_PHONE_NUMBER_ID) return;

  const body = messageText(e, { coex: channel?.coex === true }).trim() || `[${(e.type as string) ?? "message"}]`;
  // A counselor's photo / PDF / voice note sent from the phone app carries a
  // media id like any inbound one. Without this it logged as a placeholder with
  // no file behind it, so Live Chat showed "[document message]" and the
  // counselor's own attachment was unrecoverable from the portal.
  const media = await rehostMedia(e, channel);
  const conv = await getOrCreateConversation(to, "", channel?.id ?? null);
  await appendConvMessage({ conversationId: conv.id, role: "assistant", body, metaId: id, source: "agent", channelId: channel?.id ?? null, mediaUrl: media?.url ?? null, mediaType: media?.mime ?? null });
  // The counsellor wrote first from their own phone: file the chat under their
  // number, off a shared line like Masterclass (store.ts).
  await autoHandoverOnCounselorSend(conv, channel);
  await touchOutbound(conv.id, body);
  if (conv.botEnabled) await setBotEnabled(conv.id, false);  // human takeover from the phone app
  // after(), NOT a bare `void`: this is the LAST work in the request, so an
  // un-awaited promise gets dropped when the serverless instance freezes on
  // response — the counselor's phone-app reply then reaches Live Chat but never
  // LeadSquared. Verified: an injected echo logged to wa_conv_messages and
  // pushed NOTHING to wa_crm_session. Same reason the inbound path uses after().
  after(() => pushWaActivity({ phone: to, direction: "outbound", body, via: "agent" }));
  console.log(JSON.stringify({ tag: "wa_echo", phone: `…${to.slice(-4)}`, channel: channel?.name ?? "primary" }));
}

// Liveness heartbeat: stamp "an inbound reached us" at most every 2 minutes so
// the health card can show webhook freshness without a write per message.
let lastInboundBeat = 0;

// Handles one inbound message: dedup, opt-out, persist, trigger AI reply.
async function handleInboundScoped(value: Record<string, unknown>, m: Record<string, unknown>) {
  const id = m.id as string;
  const from = (m.from as string) || "";
  if (!id || !from) return;
  if (await messageLogged(id)) return;                       // webhook retry — already handled
  if (!(await claimWebhookEvent(`wa:${id}`, { strict: true }))) return;        // atomic guard against concurrent redelivery

  // Multi-number routing: Meta tells us which of our numbers received this.
  // Replies must go out from the same number; null = env single-number mode.
  const phoneNumberId = ((value.metadata as Record<string, unknown>)?.phone_number_id as string) ?? "";
  const channel: Channel | undefined = (await getChannelByPhoneNumberId(phoneNumberId)) ?? undefined;
  // Counselor 1:1 line or broadcast-only line: store + log the inbound as
  // normal, but never run any bot automation (welcome/away, flow,
  // keyword/inactivity sequence, AI reply, follow-up). It sends only what a
  // human/template pushes from the portal.
  const manual = noAutomation(channel);

  // Shared-WABA guard: webhooks arrive for EVERY number on the WABA. Only
  // handle numbers this portal owns (a channel row or the env number) —
  // other numbers may be served by a different system; never double-handle.
  if (!channel && phoneNumberId && phoneNumberId !== process.env.META_WA_PHONE_NUMBER_ID) {
    console.log(JSON.stringify({ tag: "webhook_skip_foreign_number", phoneNumberId }));
    return;
  }
  // Liveness heartbeat — AFTER the foreign-number guard, so traffic to numbers
  // we don't own can't keep the "inbound webhooks" freshness light green.
  if (Date.now() - lastInboundBeat > 120_000) {
    lastInboundBeat = Date.now();
    void setSetting("webhook_last_inbound", new Date().toISOString()).catch(() => undefined);
  }

  let text = messageText(m, { coex: channel?.coex === true }).trim();
  let mediaUrl: string | null = null;     // inbound voice note, re-hosted for Live Chat playback
  let mediaType: string | null = null;
  const contacts = (value.contacts as Record<string, unknown>[]) ?? [];
  const profileName = ((contacts[0]?.profile as Record<string, unknown>)?.name as string) ?? "";

  // Inbound voice note → transcribe (Gemini) and treat the transcript as the
  // message, so flows, the AI and everything else work exactly as for text.
  // (messageText returns a "🎤 Voice note" label for audio, so key off the
  // type — never the text, which is non-empty here.)
  if (m.type === "audio") {
    const audioId = (m.audio as Record<string, unknown> | undefined)?.id as string | undefined;
    const media = audioId ? await downloadMedia(audioId, channel) : null;
    if (!media) console.warn(JSON.stringify({ tag: "voice_download_failed", from: `…${from.slice(-4)}`, audioId: !!audioId }));
    // Voice-note transcription is a Scale feature (entitlements.ts). Without it
    // the existing fallback applies: the clip is kept on a counsellor line, and
    // a bot line asks the customer to type the question.
    // Kept (here and the two uploads below): past the shared-WABA guard, no
    // channel row means the env number, which is the company's own line.
    const canVoice = (await entitlementsFor(channel?.tenantId ?? COMPANY_TENANT_ID)).features.has("voice");
    const transcript = media && canVoice ? await transcribeAudio(media) : null;
    if (media && !transcript) console.warn(JSON.stringify({ tag: "voice_transcribe_failed", from: `…${from.slice(-4)}`, mime: media.mimeType }));
    if (media && transcript) {
      text = transcript;
      // Re-host the clip so the agent can replay it next to the transcript.
      mediaUrl = await uploadAudio(media.data, media.mimeType, { tenantId: channel?.tenantId ?? COMPANY_TENANT_ID });
      mediaType = mediaUrl ? media.mimeType : null;
      console.log(JSON.stringify({ tag: "voice_transcribed", from: `…${from.slice(-4)}`, chars: transcript.length, stored: !!mediaUrl }));
    } else if (manual) {
      // Counselor line: never auto-send. Keep a placeholder + the clip (if we
      // got it) so the voice note still lands in Live Chat / the CRM, then let
      // it fall through to storage — the after() block won't run any automation.
      text = "🎤 Voice note";
      if (media) { mediaUrl = await uploadAudio(media.data, media.mimeType, { tenantId: channel?.tenantId ?? COMPANY_TENANT_ID }); mediaType = mediaUrl ? media.mimeType : null; }
    } else {
      await sendText(from, "Sorry, I couldn't quite catch that voice note — could you type your question?", channel);
      return;
    }
  }

  // Inbound image / video / document / sticker → re-host so it shows in Live Chat.
  // The customer's caption (if any) becomes the message text; otherwise the
  // "[image message]" placeholder is kept so the AI / list behave as before.
  if (!mediaUrl && (m.type === "image" || m.type === "video" || m.type === "document" || m.type === "sticker")) {
    const media = await rehostMedia(m, channel);
    if (media) {
      mediaUrl = media.url;
      mediaType = media.mime;
      console.log(JSON.stringify({ tag: "media_stored", from: `…${from.slice(-4)}`, type: m.type, mime: media.mime }));
    }
    // messageText already resolved the caption (and a document's filename), so
    // `text` needs no second read of the node here.
  }

  // Opt-out keyword — suppress, confirm, and stop. Never invoke the bot.
  if (OPTOUT_RE.test(text)) {
    await addOptout(from, "inbound STOP");
    await sendText(from, "You've been unsubscribed and won't receive further messages. Reply START to opt back in.", channel);
    return;
  }
  // An "Opt-In" tap (or the words typed) is consent for marketing, recorded
  // with this message as the evidence. START is not: it only undoes a STOP.
  const optInReply = () => grantConsentFromReply({
    phone: from, text, messageId: id,
    repliedTo: (m.context as Record<string, unknown> | undefined)?.id as string | undefined,
    tapped: m.type === "button" || m.type === "interactive",
  });
  // Opt back in — the STOP confirmation promises "Reply START to opt back in".
  if (OPTIN_RE.test(text) && (await optoutSet()).has(last10(from))) {
    await removeOptout(from);
    if (OPTIN_REPLY_RE.test(text)) await optInReply();
    await sendText(from, "Welcome back! You're subscribed again and will receive our updates. Reply STOP anytime to opt out.", channel);
    return;
  }
  // Already opted out — ignore inbound entirely.
  if ((await optoutSet()).has(last10(from))) return;

  // ── Opted in: the "Opt-In" button on a template, or the words typed ─────────
  //
  // Mindbird sends a MARKETING template only to someone with an opt-in on
  // record, so a tap that recorded nothing left the student skipped by every
  // marketing broadcast after it. Recorded, thanked in one line, then stored
  // and shown in Live Chat like any message; the bot stays out of it below,
  // because "Opt-In" is not a question. A counselor line records it but, as
  // always, sends nothing automatically.
  let optedIn = false;
  if (OPTIN_REPLY_RE.test(text)) {
    await landCapturedLead(from, from, "whatsapp");   // consent sits on the contact, so make sure there is one
    optedIn = await optInReply();
    // The confirmation answers the person's own Opt-In, so a broadcast-only
    // line sends it too; a counsellor's personal line stays fully hands-off.
    if (optedIn && channel?.mode !== "manual") {
      await sendText(from, "Thank you! You're subscribed and will receive our updates on WhatsApp. Reply STOP anytime to opt out.", channel);
    }
  }

  // ── A lead who was being nurtured has answered ───────────────────────────
  //
  // Stops every active journey for this number, records what they said on the
  // CRM timeline, and raises the task that actually reaches a counsellor —
  // "Yes, call me now" becomes a 30-minute task, "Close my enquiry" becomes an
  // opt-out, an ordinary typed question becomes a callback task like any tap.
  //
  // Placed AFTER the opt-out gates so a STOP is still handled as a STOP, and
  // BEFORE the bot, flows and keyword routing, because a person who replied to
  // a nurture is a person a human should have, not one the bot should answer
  // over the top of.
  //
  // Awaited rather than fired and forgotten: Meta gives this handler a short
  // budget, but the stop is the whole point and a floating promise in a
  // serverless function is a promise that may never run.
  //
  // It never throws — every branch inside is caught — so a CRM outage cannot
  // turn a delivered webhook into a redelivered one.
  const handoff = await handleLeadResponse(from, text, { channel });
  if (handoff.optedOut) {
    // handleLeadResponse already sent the library's closing line, which ends
    // with the way back in. Sending a second one here would say the same
    // thing twice to somebody who just asked us to stop.
    if (!handoff.replySent) {
      await sendText(from, "Your enquiry is closed and you won't receive further messages. Reply START if you change your mind.", channel);
    }
    return;
  }

  // Handle Hub attribution — a tracked link/QR embeds "[ref:CODE]" in the prefilled
  // first message. Capture which source (QR / ad / bio) started the chat, then strip
  // the token so every downstream path (storage, flows, keywords, CRM) sees only the
  // customer's real text. Resolved BEFORE the CRM push so a paid-ad chat's new lead
  // lands under that source's label (e.g. "ppc-whatsapp") instead of "WhatsApp";
  // the resolve is a single indexed read and only runs when a ref is present.
  let adSource: string | undefined;   // Handle Hub source label → LSQ lead Source (new leads only)
  // Session-level attribution (0078). A 12-char code is a SESSION — one
  // visitor, carrying their GCLID; a 7-char one is a SOURCE, shared by everyone
  // who clicked that ad. Resolving session-first is safe by construction (the
  // lengths cannot collide) and a hit gives strictly more: the visitor, their
  // click, AND the campaign, because the session row stores the source code too.
  let sessionRef: SessionRef | null = null;
  // Collected here, written once the contact is known to exist (see below).
  const refAttrs: Record<string, string> = {};
  // Shape of the zero-width code, taken before anything strips it. Counts
  // only — see refprobe.ts for what is deliberately not recorded.
  const refShape = invisibleRefShape(text);
  const visibleRef = REF_RE.test(text || "");
  const hhRef = parseRef(text);
  if (hhRef) {
    const stripped = stripRef(text);
    if (stripped) text = stripped;

    sessionRef = await resolveSessionRef(hhRef).catch(() => null);
    if (sessionRef) void markSessionRefMatched(hhRef, id);

    // Campaign attribution still comes from the SOURCE code — the session's
    // when it has one. Without this line a graded lead would lose its Source
    // label, which is the regression most likely to slip through unnoticed.
    const sourceCode = sessionRef ? sessionRef.sourceRefCode : hhRef;
    const src = sourceCode ? await resolveRef(sourceCode).catch(() => null) : null;
    if (src) {
      adSource = src.label;
      void recordTouch(src.id);
      refAttrs.handle_source = src.label;
      // The label already names the course — ppc-wa-da-delhi is Data
      // Analytics — and LeadSquared does not hold one for these leads (0 of
      // the 1,000 most recent on Not Reachable). Reading it here is what
      // lets the day 7, 12 and 18 drip steps address them at all.
      //
      // Only set when the label states a subject; a place or an action
      // returns null rather than a guess. The contact's own value always
      // wins — this fills a blank, it never corrects somebody.
      const fromLabel = courseFromLabel(src.label);
      if (fromLabel) refAttrs["Product Name"] = fromLabel;
    }
    // Stamped on the contact as well as pushed to LSQ, so a lead that failed to
    // grade can be told apart from one that never carried a GCLID at all.
    if (sessionRef?.gclid) refAttrs.gclid = sessionRef.gclid;
    if (sessionRef?.sclxId) refAttrs.sclx_id = sessionRef.sclxId;
    // Where they came from, in the platforms' own words and in one readable
    // phrase. Carried from /chat on the session row (0108), because by the
    // time a message reaches us the URL that held it is long gone.
    if (sessionRef?.utm) Object.assign(refAttrs, utmAttributes(sessionRef.utm));
    // When this attribution was collected. Without it the copy on the contact
    // has no age, and a click from a fortnight ago would file today's organic
    // message as paid — see ATTRIBUTION_FRESH_MS.
    if (Object.keys(refAttrs).length) refAttrs[ATTRIBUTION_AT_ATTR] = new Date().toISOString();
  }

  // Ensure the sender is a contact, then attach to a conversation. The receiving
  // channel stamps first-touch attribution (which number produced the lead).
  await upsertContacts([{ phone: from, name: profileName }], "inbound", channel?.id ?? null).catch(() => undefined);

  // The strip-rate study (7-14 Oct). Paid traffic only, which we only know
  // once the label has resolved — from this message or from the contact.
  // Measurement only: it reads values already computed above and changes
  // nothing. No part of the message body is recorded.
  const probePaid = () => PPC_WA_LABEL.test(adSource ?? "");

  // ── Attribution is stamped AFTER the contact exists ───────────────────────
  //
  // These three used to be written inside the block above, which runs BEFORE
  // upsertContacts. setContactAttributes looks the contact up and returns
  // silently when it finds nothing, so on a brand-new number — which is every
  // first-time paid visitor, the only people this data is collected for — the
  // write landed nowhere and raised nothing.
  //
  // It looked like the tracked links were broken. They were not: 66 sessions
  // decoded and matched between 20 September and 5 October, and the source
  // labels' touch counters kept climbing throughout. Only the copy on the
  // contact was missing, so every report built on it read empty — 4 contacts
  // carried handle_source out of thousands.
  if (Object.keys(refAttrs).length) {
    // FILL-IF-EMPTY for the course, specifically. setContactAttributes
    // merges and overwrites, so without this a lead who told us their course
    // in a conversation would have it replaced by whatever their original
    // link implied — a worse answer from a weaker source. The rest of
    // refAttrs is attribution about THIS message and is meant to win.
    if (refAttrs["Product Name"]) {
      const held = (await getContactByPhoneLoose(from).catch(() => null))?.attributes as Record<string, string> | undefined;
      if (String(held?.["Product Name"] ?? "").trim()) delete refAttrs["Product Name"];
    }
    if (Object.keys(refAttrs).length) void setContactAttributes(from, refAttrs).catch(() => undefined);
  }

  // ── Attribution the MESSAGE did not carry ─────────────────────────────────
  //
  // Everything above reads the campaign out of a [ref:CODE] inside the message
  // body. The /chat bridge, though, stamps handle_source, gclid and sclx_id on
  // the CONTACT at click time — seconds before the first message arrives — and
  // a prefilled text does not always carry the code.
  //
  // Lead 487960ac is the worked example, and the window is two seconds wide:
  //
  //   18:11:34.65  contact stamped by the bridge: label + gclid + sclx_id
  //   18:11:36.95  inbound "Hi! I'd like to learn more about the courses…"
  //                                                        ← no [ref:…]
  //   18:11:43     lead created, Source "WhatsApp", no label, no click ids
  //
  // The data was already on the contact. Nothing looked at it, and nothing
  // downstream could repair it afterwards. So when the message says nothing,
  // ask the contact — it is a read we have already paid for on most paths, and
  // it only ever ADDS attribution where there was none.
  let storedGclid: string | undefined;
  let storedSclx: string | undefined;
  if (!adSource || !sessionRef?.gclid || !sessionRef?.sclxId) {
    const held = (await getContactByPhoneLoose(from).catch(() => null))?.attributes as Record<string, string> | undefined;
    const merged = mergeAttribution({ label: adSource, gclid: sessionRef?.gclid, sclxId: sessionRef?.sclxId }, held);
    adSource = merged.label;
    storedGclid = merged.gclid;
    storedSclx = merged.sclxId;
  }

  // Click-to-WhatsApp ad attribution — when the chat was opened from an ad,
  // Meta attaches a referral object. Stamp the contact so the Ads tab can show
  // exactly which ad produced which conversations and leads.
  //
  // ad_id answers "which ad produced this?" for reporting. ctwa_clid is the
  // different, and for optimisation the more important, half: it is the click
  // identifier Meta requires on a Conversions API event to credit a downstream
  // conversion back to the click-to-WhatsApp ad. Without it a CTWA campaign can
  // report conversations but can never be optimised on what those conversations
  // are worth, because the conversion cannot be tied to the click.
  //
  // Originally PR #1, opened 14 Sep. The branch fell 468 files behind main, so
  // merging it would have reverted a month of work; the ten lines are applied
  // here instead and the PR closed against this commit.
  const referral = m.referral as Record<string, unknown> | undefined;
  if (referral?.source_id || referral?.ctwa_clid) {
    void setContactAttributes(from, {
      ...(referral.source_id ? { ad_id: String(referral.source_id) } : {}),
      ...(referral.headline ? { ad_headline: String(referral.headline).slice(0, 120) } : {}),
      ...(referral.source_type ? { ad_source: String(referral.source_type) } : {}),
      ...(referral.ctwa_clid ? { ctwa_clid: String(referral.ctwa_clid) } : {}),
    }).catch(() => undefined);
  }

  // WhatsApp form submission → every answer becomes a contact attribute.
  const answers = formAnswers(m);
  if (answers && Object.keys(answers).length) {
    await setContactAttributes(from, answers).catch(() => undefined);
  }

  // Put everything we know about this lead onto their CRM record.
  //
  // This used to fire only when a form had just supplied an email or a city,
  // which made finishing the form the ONLY way a lead ever got a name in
  // LeadSquared — and most leads do not finish it. Their paid-lead record is
  // created by the ad click before we ever see a message, so it starts with a
  // phone and nothing else, and we were leaving it that way.
  //
  // Safe to call on every inbound: it compares what we hold against what was
  // last pushed and makes no CRM call unless something actually changed. The
  // form answers are written above first, so a submission is picked up on the
  // same message that carried it.
  // Registered further down, once the lead Source is known — see the note
  // there. It used to run here, and that is what cost lead 487960ac its
  // attribution.
  let conv = await getOrCreateConversation(from, profileName, channel?.id ?? null);
  const isNewChat = conv.isNew === true;
  // A customer writing to a counsellor's own line hands them the lead. Placed on
  // the INBOUND path only — the coexistence echo path (handleEcho) must not move
  // ownership, or a counsellor forwarding something from their phone app would
  // claim a lead nobody handed them.
  conv = await autoHandoverToCounselorLine(conv, channel ?? null);
  const savedInbound = await appendConvMessage({ conversationId: conv.id, role: "user", body: text, metaId: id, source: "inbound", channelId: channel?.id ?? null, mediaUrl, mediaType });
  await touchInbound(conv.id, text);
  // Someone new: tell the business's Slack / CRM (after the response).
  if (isNewChat) emitOutbound(conversationEvent("lead.created", conv, { text }));

  // Form submission → record it (sent→submitted) for the Responses view + chat.
  if (answers && Object.keys(answers).length) {
    await recordFormSubmitted(conv.id, from, answers).catch(() => undefined);
  }

  // In-chat checkout: a checkout-flow submission (carries a delivery address)
  // for a contact with an open cart → create the order and confirm. Never on a
  // manual (counselor) line — that's an automated send.
  if (!manual && answers && Object.keys(answers).some(k => k.includes("address")) && await getOpenCart(from)) {
    try {
      const order = await checkoutCart({ phone: from });
      if (order) {
        const msg = "✅ Order placed! Thanks — we've got your details and will confirm shortly.";
        const r = await sendText(from, msg, channel);
        if (r.id) await appendConvMessage({ conversationId: conv.id, role: "assistant", body: msg, metaId: r.id, source: "bot", channelId: channel?.id ?? null }).catch(() => undefined);
      }
    } catch (e) { console.error("[webhook] checkout", e); }
  }

  // Mirror the lead's reply onto their LeadSquared timeline (no-op when LSQ unset).
  // Lead SOURCE for a new CRM lead: a tracked-link [ref:CODE] source wins (most
  // specific — one campaign link), else the receiving NUMBER's own source (so
  // leads are attributable to the 9007 vs 908x line), else the generic default.
  // Paid WhatsApp leads share ONE Source with the page label in mx_Type_Filter;
  // everything else keeps the behaviour it had. The rules, and why, live in
  // waLeadAttribution.
  const { source: leadSource, typeFilter: paidLabel } = waLeadAttribution({
    label: adSource, hasSession: !!sessionRef || !!storedSclx, channelSource: channel?.crmSource,
  });
  // The visitor's click identifiers, on their way to Google Ads bidding.
  //
  // Schema names verified against live LSQ metadata (LeadsMetaData.Get, 8 Sep):
  // mx_gclid is LOWERCASE, and both are Text / MaxLength 256 /
  // LockAfterCreate 0. Neither may become a Select field: a Select given an
  // unlisted value throws MXUnknownAttributeException and silently fails the
  // ENTIRE payload, including the valid attributes sent alongside it.
  //
  // lsqAttributes drops empties and LSQ's "-" placeholder rather than writing
  // one — see the note on it.
  if (probePaid()) {
    after(() => recordRefProbe({ ...refShape, visible: visibleRef, ref: sessionRef?.refCode ?? hhRef ?? null }));
  }

  // The CRM copy of the same answer. lsqAttributes drops anything empty, so
  // a lead with no UTMs sends no UTM fields rather than five blanks — and an
  // existing lead's values are never cleared by a later untagged message.
  //
  // Read from the CONTACT first, not just this session: a lead's second
  // message carries no ref code, and the attribution was stamped on their
  // contact when the first one arrived.
  const heldUtm = (await getContactByPhoneLoose(from).catch(() => null))?.attributes as Record<string, string> | undefined;
  const utm = {
    source: sessionRef?.utm?.source ?? heldUtm?.utm_source,
    medium: sessionRef?.utm?.medium ?? heldUtm?.utm_medium,
    campaign: sessionRef?.utm?.campaign ?? heldUtm?.utm_campaign,
    term: sessionRef?.utm?.term ?? heldUtm?.utm_term,
    content: sessionRef?.utm?.content ?? heldUtm?.utm_content,
    fbclid: sessionRef?.utm?.fbclid ?? heldUtm?.fbclid,
    gclid: storedGclid ?? sessionRef?.gclid,
  };
  const lsqFields = lsqAttributes([
    ["mx_gclid", storedGclid ?? sessionRef?.gclid],
    ["mx_sclx_id", storedSclx ?? sessionRef?.sclxId],
    ["mx_mx_UTM_Source", utm.source],
    ["mx_mx_UTM_Medium", utm.medium],
    ["mx_mx_UTM_Campaign", utm.campaign],
    ["mx_mx_UTM_Term", utm.term],
    ["mx_mx_UTM_Content", utm.content],
    ["mx_FBCLID", utm.fbclid],
    // One readable phrase, so "where did this lead come from?" is answerable
    // from the lead page without reading five fields and knowing the jargon.
    ["mx_Source_Class", deriveOrigin(utm).label === "Unknown" ? null : deriveOrigin(utm).label],
  ]);
  // ── Why the profile sync is registered HERE, not thirty lines earlier ─────
  //
  // Both of these can be the call that CREATES the lead, and whichever gets
  // there first decides its Source for ever, because Source is never rewritten
  // on a lead that already exists. syncLeadProfile used to hardcode
  // "WhatsApp", so on a brand-new paid lead it won the race and filed the
  // lead as organic; the attribution push then arrived, found the lead
  // existing, and correctly left Source alone.
  //
  // That is what happened to lead 487960ac on 5 Oct, and the ref was NOT
  // missing — the contact carries its label, which is only ever written when
  // a code resolves. It reads as missing because the code is stripped out of
  // the message before we store it.
  //
  // So the resolved Source is passed in, and it no longer matters which of
  // the two wins.
  after(() => syncLeadProfileOnce(from, { name: profileName, source: leadSource }));

  // profileName seeds a brand-new lead's name so it isn't created as "No Name"
  // (existing leads keep theirs; a flow-captured name backfills later).
  after(() => pushWaActivity({ phone: from, direction: "inbound", body: text, via: "lead", source: leadSource, name: profileName || undefined, ...(paidLabel ? { typeFilter: paidLabel } : {}), ...(lsqFields.length ? { fields: lsqFields } : {}) }));

  // A reply to a campaign on a number nobody watches → a LeadSquared task for
  // the lead's counsellor, once a day, and the chat flagged for a person
  // (counsellorreply.ts). After the RNR hand-off, so its task is never doubled.
  after(() => alertCounsellorOnReply({
    phone: from, text, conversationId: conv.id, conversationStatus: conv.status,
    channel: channel ? { id: channel.id, name: channel.name, mode: channel.mode } : undefined,
    rnrTaskCreated: handoff.taskCreated, optedIn, profileName: profileName || undefined,
  }));

  // Growth opt-in: if this message matches a growth tool's prefilled keyword,
  // apply its action (tag + sequence enrollment) and count the conversion.
  // Skipped on manual lines — enrolling a counselor lead into a drip is exactly
  // the automation those lines must never trigger.
  if (!manual) try {
    const tool = await growthToolForOptIn(text);
    if (tool) {
      if (tool.tag) await addContactTag(from, tool.tag);
      if (tool.sequenceId) await enroll(tool.sequenceId, { phone: from, platform: "whatsapp", conversationId: conv.id });
      await recordGrowthConversion(tool.id);
    }
  } catch (e) { console.error("[webhook] growth opt-in", e); }

  // After the 200 ack: welcome → away notice → AI reply, in that order so the
  // greeting lands before the answer. claimReply/claimWelcome guard double-sends.
  after(async () => {
    // Identity capture first — runs even when a human owns the chat (it's data
    // collection, not bot behaviour). Organic WhatsApp leads land in Contacts
    // (named from the WA profile), and a DIFFERENT number typed in chat is kept
    // as the alternate: on the contact (alternate_phone) and on the LSQ lead's
    // Mobile ("Alternate Number") field. Phone, the lead's main number, stays
    // their WhatsApp number — see alternateNumberField.
    try {
      await landCapturedLead(from, from, "whatsapp");
      const altDigits = (extractPhone(text) ?? "").replace(/\D/g, "");
      const own = from.replace(/\D/g, "");
      if (altDigits && !(own === altDigits || own.endsWith(altDigits) || altDigits.endsWith(own))) {
        await setContactAttributes(from, { alternate_phone: altDigits });
        void syncLeadProfile({ phone: from, phoneAlt: altDigits });
      }
    } catch (e) { console.error("[webhook] identity capture", conv.id, e); }
    // Counselor 1:1 line: no automation past this point — the inbound is stored,
    // shown in Live Chat, logged to the CRM, and identity-captured above, but no
    // welcome/away, flow, sequence, AI, or follow-up ever fires.
    if (manual) return;
    // Opted in above and already thanked: there is nothing for the bot to answer.
    if (optedIn) return;
    // A human owns the chat → the bot stays silent on every path (welcome, away,
    // flow AND ai), matching IG/Messenger/web-chat. bot_enabled is flipped off only
    // by a human (inbox reply / CRM / manual toggle); "escalated" is NOT silenced.
    if (!conv.botEnabled || conv.status === "paused") return;
    // Burst coalescing: a visitor firing several messages a second apart ("Hi"
    // then "I want to know about courses") would otherwise race one bot turn per
    // message — two flow greetings, or a greeting stacked on an escalation,
    // landing together as if the bot answered itself with no reply from the user.
    // When a NEWER inbound has already been recorded for this conversation, let
    // that later turn own the reply and drop this one. The newest message has
    // nothing newer, so exactly one turn proceeds; the awaiting-reply cron is the
    // backstop if that last turn ever dies mid-flight.
    if (savedInbound && await hasNewerInbound(conv.id, savedInbound.createdAt).catch(() => false)) return;

    // If a drip is already driving this contact, stay quiet — no welcome, no AI —
    // so the sequence owns the thread (until it completes) and nothing collides.
    // ── Has the drip machinery already answered this message? ───────────
    //
    // This used to ask the database "is this lead mid-journey", and that
    // was right until handleLeadResponse started STOPPING the journey
    // higher up this same function. By the time we get here the enrolment
    // is stopped, so the query says false for exactly the person the guard
    // exists to protect: somebody who just tapped a drip button.
    //
    // What they would get is three messages for one tap — the
    // acknowledgement rnrhandoff already sent, then the welcome greeting,
    // then an AI answer to "Request a callback". A counsellor has been
    // alerted; two more bots talking over that is the failure the whole
    // hand-off was built to prevent.
    //
    // So the question is asked about the moment the message ARRIVED:
    // either a journey was running and we stopped it, or we sent a canned
    // reply, or they are still enrolled in something.
    const handledByDrip = handoff.stopped > 0 || !!handoff.replySent
      || await hasActiveEnrollment(from).catch(() => false);

    // Chatbot flows take precedence: an ad-bound flow (CTWA lead from a campaign
    // with a flow attached), then keyword triggers and in-progress sessions.
    // Runs BEFORE the welcome greeting: a flow's own start node IS the greeting,
    // so sending the generic welcome too stacks two "Welcome to …" messages —
    // exactly the duplicate greeting users reported. Off-script messages fall
    // through to the AI (smarter than a dead-end).
    let adFlowId: string | undefined;
    if (referral?.source_id) {
      adFlowId = (await resolveFlowIdForAd(String(referral.source_id)).catch(() => null)) ?? undefined;
    }
    let flowHandled = false;
    try { flowHandled = await handleFlowMessage(conv.id, from, text, { channel, adFlowId }); }
    catch (e) { console.error("[webhook] flow", conv.id, e); }

    try {
      const [welcome, away] = await Promise.all([getWelcomeSetting(), getAwaySetting()]);

      // First-ever message from this contact → one-time greeting. Claim it (marks
      // the conversation welcomed) even when a flow just answered, so it can never
      // resurface mid-chat later; only SEND it when NO flow handled the message.
      if (welcome.enabled && !conv.welcomed && !handledByDrip) {
        const claimed = await claimWelcome(conv.id);
        if (claimed && !flowHandled) {
          const sent = await sendText(from, welcome.text, channel);
          if (sent.id) await appendConvMessage({ conversationId: conv.id, role: "assistant", body: welcome.text, metaId: sent.id, source: "bot", channelId: channel?.id ?? null });
        }
      }

      // Outside working hours → away notice, at most once per 12h per conversation.
      // Skipped when a flow is actively handling the chat — an "we're closed" line
      // interleaved with the flow's own replies just reads as contradictory noise.
      if (!flowHandled && away.enabled && isOutsideWorkingHours(away)) {
        const mem = await loadMemory(conv.id).catch(() => ({} as Awaited<ReturnType<typeof loadMemory>>));
        const lastAway = mem.lastAwayAt ? Date.parse(mem.lastAwayAt) : 0;
        if (Date.now() - lastAway > 12 * 3600 * 1000) {
          const sent = await sendText(from, away.text, channel);
          if (sent.id) {
            await appendConvMessage({ conversationId: conv.id, role: "assistant", body: away.text, metaId: sent.id, source: "bot", channelId: channel?.id ?? null });
            await saveMemory(conv.id, { ...mem, lastAwayAt: new Date().toISOString() });
          }
        }
      }
    } catch (e) { console.error("[webhook] welcome/away", conv.id, e); }

    // Keyword-triggered sequence: the exact trigger word opts the contact into a
    // timed follow-up. Like flows, it takes precedence over the generic AI reply
    // so the drip drives the chat (its first step may be delayed, e.g. 2 min).
    let sequenceTriggered = false;
    if (!flowHandled) {
      try {
        const seq = await matchKeywordSequence("whatsapp", text);
        if (seq) { await enroll(seq.id, { phone: from, platform: "whatsapp", conversationId: conv.id, restart: true }); sequenceTriggered = true; }
      } catch (e) { console.error("[webhook] keyword sequence", conv.id, e); }
    }

    // isAiEnabled: the global AI switch — checked here too (not just inside
    // respondToConversation) so we never flash "typing…" with the AI off.
    if (!flowHandled && !sequenceTriggered && !handledByDrip && process.env.LLM_BOT_ENABLED !== "false" && (await isAiEnabled())) {
      // Who the AI answers (aiaudience.ts) is decided BEFORE "typing…", so a
      // person the business's rules leave to the team never sees the AI start.
      let plan: AiReplyPlan | undefined;
      try { plan = await aiReplyPlan(conv, channel); }
      catch (e) { console.error("[webhook] ai audience", conv.id, e); return; }   // unsure who this is → the AI stays out
      if (!plan.answer) { await noteAudienceSkip(conv.id); return; }
      await sendTypingIndicator(id, channel);   // "typing…" while the AI composes
      try { await respondToConversation(conv.id, { plan }); }
      catch (e) { console.error("[webhook] respond", conv.id, e); }
    }
  });
}

/** How long to wait before re-applying a "failed" status that found no send row yet. */
const FAILED_RETRY_MS = 5_000;

// POST — inbound messages + delivery/read status updates. Verifies signature.
export async function POST(req: Request) {
  const raw = await req.text();
  if (!verifyMetaSignature(raw, req.headers.get("x-hub-signature-256"), process.env.META_WA_WEBHOOK_SECRET)) {
    return new NextResponse("Invalid signature", { status: 401 });
  }

  // Set when a message failed before it was saved. Answering 500 makes Meta
  // deliver the payload again; everything already handled in it is deduped,
  // so only the lost message is processed the second time (audit WABA-008).
  let redeliver = false;
  // Gives the claim back for a message that threw before it was saved. A
  // message that WAS saved is not retried: replying twice is worse than the
  // reply backstop picking up a missing reply.
  const giveBack = async (prefix: string, item: Record<string, unknown>, table: "conv" | "either") => {
    const id = String(item.id ?? "");
    if (!id) return;
    const saved = await messageLogged(id).catch(() => true) || (table === "either" && await sendLogged(id).catch(() => true));
    if (saved) return;
    await releaseWebhookEvent(`${prefix}:${id}`).catch(() => undefined);
    redeliver = true;
  };

  try {
    const body = JSON.parse(raw);
    for (const entry of body.entry ?? []) {
      for (const change of entry.changes ?? []) {
        const value = (change.value ?? {}) as Record<string, unknown>;

        // Delivery/read status updates.
        for (const status of (value.statuses as Record<string, unknown>[]) ?? []) {
          const id = status.id as string;
          const at = status.timestamp ? new Date(Number(status.timestamp) * 1000).toISOString() : new Date().toISOString();
          if (status.status === "delivered") await updateLogByMessageId(id, "delivered", at);
          else if (status.status === "read") await updateLogByMessageId(id, "read", at);
          // A send Meta accepted (we got a message id back) can still fail to
          // reach the customer. Dropping these left every such row sitting at
          // "sent" forever, so delivery rates read better than reality and the
          // reason was lost.
          else if (status.status === "failed") {
            const e = (((status.errors as Record<string, unknown>[]) ?? [])[0] ?? {}) as Record<string, unknown>;
            const detail = (e.error_data as { details?: string } | undefined)?.details;
            const reason = [e.title, detail || e.message].filter(Boolean).join(" — ")
              || (e.code ? `Meta error ${e.code}` : "Delivery failed (no reason given)");
            const matched = await updateLogByMessageId(id, "failed", at, String(reason));
            // Meta can report the drop before the send's row is saved (131049
            // arrives in about a second). A failure that found no row would
            // otherwise be lost and the row read "sent" for ever, so look once
            // more a few seconds later. Harmless when the row had simply moved
            // on: the update only ever applies to a row still at "sent".
            if (!matched) after(async () => {
              await new Promise(r => setTimeout(r, FAILED_RETRY_MS));
              await updateLogByMessageId(id, "failed", at, String(reason)).catch(() => false);
            });

            // ── "Not on WhatsApp" almost always arrives HERE ──────────────
            //
            // 131026 says something about the RECIPIENT rather than about
            // us, and it is the one delivery failure worth acting on: the
            // same dead number is otherwise retried by every future
            // campaign, and nobody can list them to be re-checked by phone.
            //
            // The send path checks for it too, but Meta rarely refuses at
            // send time — it accepts, returns a message id, and reports the
            // failure seconds later in this webhook. A flag that only fired
            // on the synchronous case would essentially never fire.
            // Both contact side effects below find the contact BY PHONE, so
            // they run as the business whose number sent the message. Outside
            // a context they matched every business's contact with that phone
            // — and the company's own context is unconfined, which is why the
            // lookups also filter explicitly (tenantfilter.ts). A number that
            // is not ours (owner null) touches nobody's contacts.
            const owner = await tenantForValue(value);
            if (Number(e.code) === WA_NOT_ON_WHATSAPP) {
              const to = String(status.recipient_id ?? "");
              if (to && owner) await withTenantIfEnabled(owner, () => markNumberNotOnWhatsApp(to, `Meta ${e.code}: ${reason}`)).catch(() => false);
            }

            // ── A dropped RNR nudge has to give the day back ──────────────
            //
            // The nudge route stamps "Message A went out" the moment Meta
            // returns a message id, which is BEFORE Meta decides whether to
            // deliver it. When it then drops the message — 131049, the
            // marketing frequency cap — the stamp is a lie that costs the
            // lead the rest of the day and sends them Message B tomorrow
            // referring to an A they never got. Retract it here.
            //
            // Not gated on 131049: whatever the code, a message that failed
            // was not received, so the stamp is wrong either way.
            const dropped = String(status.recipient_id ?? "");
            if (dropped && owner) {
              const r = await withTenantIfEnabled(owner, () => revertDroppedNudge(dropped, new Date(at), reason)).catch(() => null);
              if (r?.reverted) {
                console.warn(JSON.stringify({
                  tag: "rnr_nudge_dropped", nudge: r.reverted, code: e.code ?? null,
                  phone: dropped.slice(-4), note: "stamp retracted — the counsellor can send again",
                }));
              }
            }
          }
        }

        // Inbound messages.
        for (const m of (value.messages as Record<string, unknown>[]) ?? []) {
          try { await handleInbound(value, m); }
          catch (e) { console.error("[webhook] inbound", e); await giveBack("wa", m, "conv"); }
        }

        // Coexistence echoes — counselor replies sent from the WhatsApp
        // Business App on this number. STRICTLY gated on the smb_message_echoes
        // subscription field: Meta's plain message_echoes field also echoes
        // Cloud API sends, which would re-log every broadcast as an agent
        // message and pause the bot fleet-wide. (Inside the smb field the
        // array itself is named message_echoes.)
        const echoes = ((value.message_echoes ?? value.smb_message_echoes) as Record<string, unknown>[]) ?? [];
        if ((change.field as string) === "smb_message_echoes") {
          for (const e of echoes) {
            try { await handleEcho(value, e); }
            catch (err) { console.error("[webhook] echo", err); await giveBack("waecho", e, "either"); }
          }
        }

        // TEMPORARY DIAGNOSTIC — a coexistence WABA is delivering webhook calls
        // (confirmed via Vercel logs: 200, ~10ms, zero downstream calls) that
        // match none of the three shapes above. Dump the field + value's own
        // keys so the next test reveals what Meta is actually sending for it.
        // Remove once identified.
        const hasStatuses = ((value.statuses as unknown[]) ?? []).length > 0;
        const hasMessages = ((value.messages as unknown[]) ?? []).length > 0;
        const hasEchoes = (change.field as string) === "smb_message_echoes" && echoes.length > 0;
        if (!hasStatuses && !hasMessages && !hasEchoes) {
          console.log(JSON.stringify({ tag: "webhook_unhandled_payload", field: change.field, valueKeys: Object.keys(value) }));
        }
      }
    }
  } catch (err) {
    console.error("[webhook] parse error:", err);
  }
  if (redeliver) return NextResponse.json({ received: false, retry: true }, { status: 500 });
  return NextResponse.json({ received: true });
}

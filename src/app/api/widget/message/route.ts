export const maxDuration = 180;   // runs an LLM reply (match the WhatsApp webhook so a slow turn isn't killed)
import { db } from "@/lib/supabase";
import { NextResponse, after } from "next/server";
import { getChannelBySiteKey } from "@/lib/channels";
import { getOrCreateConversation, webchatConversationFor, getConversation, appendConvMessage, touchInbound, touchOutbound, getConvHistory, escalateConversation, getContactByPhone, setConversationLeadPhone, setContactAttributes, landCapturedLead } from "@/lib/store";
import { mirrorChatToCrm, type CrmLine } from "@/lib/webchatcrm";
import { generateReply, deferredToTeam } from "@/lib/llm";
import { isAiEnabled } from "@/lib/messaging-settings";
import { aiReplyPlan, noteAudienceSkip } from "@/lib/aiaudienceplan";
import { noteAiReply } from "@/lib/store";
import { discloseBeforeFirstAnswer } from "@/lib/aidisclosure";
import { handleFlowMessage, type WebchatOut } from "@/lib/flowengine";
import { pushChatActivity, phoneFromAttributes, extractPhone } from "@/lib/leadsquared";
import { corsHeaders, originAllowed, webchatConvId, validVisitorId } from "@/lib/webchat";
import { withTenantIfEnabled } from "@/lib/tenantcontext";
import { emitOutbound, conversationEvent } from "@/lib/integrations/outbound";
import { rateLimitAll, clientIp, WIDGET_MSG_PER_IP, widgetMsgPerSite } from "@/lib/ratelimit";

const CLOSING_MSG = "Thanks! Our team will follow up with you shortly. 🙌";

// Web chat has no native ad-referral the way WhatsApp/Meta ads do, so the
// widget captures the landing page's own utm_source/utm_medium/utm_campaign
// (first touch) and we combine them into a Source label like "google / cpc /
// summer_sale" — falling back to the channel's configured crmSource, same
// precedence WhatsApp uses for its Handle Hub / ad-referral source.
function utmSourceLabel(utm?: Record<string, string>): string | undefined {
  if (!utm || typeof utm !== "object") return undefined;
  const parts = [utm.utm_source, utm.utm_medium, utm.utm_campaign].map(s => (typeof s === "string" ? s : "").trim()).filter(Boolean);
  return parts.length ? parts.join(" / ") : undefined;
}

export async function OPTIONS(req: Request) {
  return new NextResponse(null, { status: 204, headers: corsHeaders(req.headers.get("origin")) });
}

// POST — a website visitor sends a message. Public + cross-origin: secured by the
// site key + the channel's origin allowlist. Persists the message, runs the AI
// (when the bot is on), and returns the reply inline so the widget shows it
// instantly; agent replies arrive via the poll endpoint.
export async function POST(req: Request) {
  const origin = req.headers.get("origin");
  const cors = corsHeaders(origin);
  let body: { siteKey?: string; visitorId?: string; text?: string; name?: string; utm?: Record<string, string> };
  try { body = await req.json(); } catch { return NextResponse.json({ error: "Invalid JSON" }, { status: 400, headers: cors }); }

  // Strings only. A number or object here was a TypeError and a 500 for any
  // anonymous caller (audit WABA-018); now it is simply missing → 400.
  const str = (v: unknown) => (typeof v === "string" ? v : "").trim();
  const siteKey = str(body.siteKey);
  const visitorId = str(body.visitorId);
  const text = str(body.text);
  if (!siteKey || !visitorId || !text) return NextResponse.json({ error: "siteKey, visitorId and text are required" }, { status: 400, headers: cors });
  // The id keys a conversation, so it must be something that can safely BE a
  // key. Ahead of the limiter because it is a regex against a string already
  // in hand, where the limiter is a database round trip — not because it
  // protects the limiter, which buckets on the address and cannot be split up
  // by varying this field.
  if (!validVisitorId(visitorId)) return NextResponse.json({ error: "visitorId is not valid" }, { status: 400, headers: cors });

  // Before the channel lookup, and well before the LLM turn below. This is the
  // only public write path with no authenticated caller: the site key sits in
  // the customer's own page source, the origin allowlist is optional, and the
  // visitor id is whatever the browser says. Everything past this line costs
  // money.
  const gate = await rateLimitAll([
    { bucket: `widget:msg:ip:${clientIp(req)}`, limit: WIDGET_MSG_PER_IP },
    { bucket: `widget:msg:site:${siteKey}`, limit: widgetMsgPerSite() },
  ]);
  if (!gate.allowed) {
    return NextResponse.json(
      { error: "Too many messages. Please wait a moment." },
      { status: 429, headers: { ...cors, "Retry-After": String(gate.retryAfterSec) } },
    );
  }

  const visitSource = utmSourceLabel(body.utm);

  const channel = await getChannelBySiteKey(siteKey);
  if (!channel || !channel.active) return NextResponse.json({ error: "Unknown or inactive web-chat key" }, { status: 404, headers: cors });
  if (!originAllowed(origin, channel.allowedOrigins)) return NextResponse.json({ error: "Origin not allowed for this web-chat key" }, { status: 403, headers: cors });

  // Everything below runs as the site key's tenant. The web chat is the one
  // public write path with no authenticated caller at all — the visitor id is
  // whatever the browser sends — so the confined client is what keeps a forged
  // visitor id from appending to another tenant's conversation, and what stops
  // a shared phone number from resolving to another tenant's contact.
  //
  // The site-key lookup above stays unscoped because it is what establishes
  // which tenant this request belongs to.
  //
  // The CRM callback inside keeps the context: Next binds an after
  // callback with AsyncLocalStorage.bind at the point after() is CALLED, which
  // captures every async store including this one. Pinned by a test, because a
  // Next upgrade that changed it would silently move the CRM sync back onto the
  // service client.
  return withTenantIfEnabled(channel.tenantId, async (): Promise<NextResponse> => {

    const id = webchatConvId(visitorId);
    // The visitor id must not open somebody else's chat: another business's,
    // or another of this business's widgets'. Checked BEFORE find-or-create,
    // which would otherwise append to that chat — and claim it for this widget
    // if it had no owner yet (webchatConversationFor).
    if ((await webchatConversationFor(id, channel.id)).foreign) {
      return NextResponse.json({ error: "visitorId is not valid" }, { status: 400, headers: cors });
    }
    let conv = await getOrCreateConversation(id, str(body.name) || "Website visitor", channel.id, "webchat");
    const isNewChat = conv.isNew === true;
    // Where a new visitor is writing from, so Live Chat can show their flag
    // before they share a number. Vercel's own header; ignored when absent or
    // before migration 0121.
    if (isNewChat) {
      const cc = (req.headers.get("x-vercel-ip-country") ?? "").trim().toUpperCase();
      if (/^[A-Z]{2}$/.test(cc) && cc !== "XX") {
        await db().from("wa_conversations").update({ country: cc }).eq("id", conv.id).then(() => {}, () => {});
        conv = { ...conv, country: cc };
      }
    }
    // Was a phone already known? If not, nothing of this chat has reached the CRM yet,
    // and once one is known the earlier part is sent first (webchatcrm.ts).
    const phoneKnownAtStart = !!(conv.leadPhone || phoneFromAttributes((await getContactByPhone(conv.phone).catch(() => null))?.attributes));
    const inboundSaved = await appendConvMessage({ conversationId: conv.id, role: "user", body: text.slice(0, 4000), source: "inbound", channelId: channel.id });
    await touchInbound(conv.id, text.slice(0, 200));
    // Capture a phone the visitor types (web chat is anonymous) so the chat can be
    // matched to a CRM lead by phone — now and on later messages.
    if (!conv.leadPhone) {
      const shared = extractPhone(text);
      if (shared) {
        await setConversationLeadPhone(conv.id, shared).catch(() => undefined);
        conv = { ...conv, leadPhone: shared };
        // New number → a Contacts row tagged web-chat; a returning lead → their
        // existing contact gains the tag and this chat picks up their known name.
        await landCapturedLead(conv.phone, shared, "web-chat");
        // Stamp the raw utm_ fields onto the contact (mirrors WhatsApp's ad_id/
        // ad_headline pattern) so they show up in the contact drawer even though
        // the combined label above is what actually reaches the CRM Source.
        if (body.utm && typeof body.utm === "object") {
          const attrs: Record<string, string> = {};
          for (const k of ["utm_source", "utm_medium", "utm_campaign", "utm_content", "utm_term"]) {
            const v = str(body.utm[k]);
            if (v) attrs[k] = v.slice(0, 100);
          }
          if (Object.keys(attrs).length) await setContactAttributes(shared, attrs).catch(() => undefined);
        }
      }
    }
    // Someone new — with a number if their first message had one.
    if (isNewChat) emitOutbound(conversationEvent("lead.created", conv, { text: text.slice(0, 500) }));
    // Every line of this request, in order, goes to the LeadSquared timeline from
    // ONE callback after the reply: the visitor's message, each flow message, the
    // AI reply, the hand-off line. Never throws into the widget.
    const crmLines: CrmLine[] = [{ body: text, direction: "inbound", via: "lead" }];
    const crmBefore = inboundSaved?.createdAt ?? new Date().toISOString();
    after(() => mirrorChatToCrm({ channel: "Web chat", lines: crmLines, phoneKnownAtStart, before: crmBefore, source: visitSource || channel.crmSource || undefined }, {
      // Read again now: a flow question may have captured the number during this request.
      resolvePhone: async () => (await getConversation(conv.id).catch(() => null))?.leadPhone || conv.leadPhone
        || phoneFromAttributes((await getContactByPhone(conv.phone).catch(() => null))?.attributes) || null,
      earlierMessages: async before => {
        const { data } = await db().from("wa_conv_messages").select("role, source, body, created_at")
          .eq("conversation_id", conv.id).lt("created_at", before).order("created_at", { ascending: true }).limit(200);
        return (data ?? []) as { role: string; source: string; body: string; created_at: string }[];
      },
      push: pushChatActivity,
    }));

    // Human has taken over (bot off) or cap reached → no AI; the agent replies from
    // the Live Chat inbox and the widget picks it up via polling.
    if (!conv.botEnabled) return NextResponse.json({ ok: true }, { headers: cors });

    // Chatbot flow first (a flow targeting "webchat"/"all" whose keyword matches, or
    // an in-progress session). It runs synchronously and we return its messages —
    // text bubbles + tappable quick-reply chips — inline so the widget shows them at
    // once. If no flow handles the message, fall through to the AI reply below.
    const flowOut: WebchatOut[] = [];
    const flowHandled = await handleFlowMessage(conv.id, conv.phone, text, { channel, collector: flowOut, onBotMessage: (body: string) => crmLines.push({ body, direction: "outbound", via: "bot" }) }).catch(() => false);
    if (flowHandled && flowOut.length) {
      const at = flowOut[flowOut.length - 1]?.at;
      return NextResponse.json({ ok: true, messages: flowOut, reply: flowOut[0]?.body, at }, { headers: cors });
    }

    const closeOut = async () => {
      const saved = await appendConvMessage({ conversationId: conv.id, role: "assistant", body: CLOSING_MSG, source: "bot", channelId: channel.id });
      await touchOutbound(conv.id, CLOSING_MSG);
      crmLines.push({ body: CLOSING_MSG, direction: "outbound", via: "bot" });
      await escalateConversation(conv.id);
      return NextResponse.json({ ok: true, reply: CLOSING_MSG, messages: [{ id: saved?.id, at: saved?.createdAt, body: CLOSING_MSG, from: "bot" }], escalated: true, id: saved?.id, at: saved?.createdAt }, { headers: cors });
    };
    // Global AI switch (Settings → AI auto-replies): flows above still answered,
    // but with the AI off the visitor must never get DEAD AIR — a web-chat form
    // that bails out to "the AI" would otherwise end in silence (seen live,
    // 2026-07-17). Hand off to the team ONCE (closing line + escalated banner);
    // later messages stay quiet (agents reply from Live Chat; the widget polls).
    if (!(await isAiEnabled())) {
      return conv.status === "escalated" ? NextResponse.json({ ok: true }, { headers: cors }) : closeOut();
    }
    // Who the AI answers (aiaudience.ts). A visitor the rules leave to the team
    // is handed over once, exactly as with the AI off — never dead air. Unsure
    // who this is (the check itself failed) → treated the same way.
    const plan = await aiReplyPlan(conv, channel).catch(() => null);
    if (!plan?.answer) {
      if (plan) await noteAudienceSkip(conv.id);
      return conv.status === "escalated" ? NextResponse.json({ ok: true }, { headers: cors }) : closeOut();
    }
    // No reply cap on web-chat DMs: like the IG/Messenger DM paths (which only cap
    // public comment loops), a website chat is a real support/sales thread that
    // legitimately runs many turns — capping it muted the bot to a canned line
    // forever, which read exactly as "the bot stopped working". The AI keeps
    // answering; only a human (or a genuine model escalate below) hands it off.

    const history = await getConvHistory(conv.id, 20);
    // Same resolution chain as WhatsApp: conversation pin / flow-stamped KB tag
    // first, then this widget's own persona + allocated KB, then global (this
    // route used to hardcode a null KB scope and skip the conversation pin).
    const r = await generateReply(history.map(h => ({ role: h.role, body: h.body, mediaUrl: h.mediaUrl, mediaType: h.mediaType })), conv.phone, plan.agentId, plan.kbTag, false, "webchat");
    if (!r.reply || r.escalate) return closeOut();

    // First answer in this chat: one line saying it's an AI (aidisclosure.ts),
    // shown in the widget just above the answer.
    const disclosed = await discloseBeforeFirstAnswer(conv, text, async () => ({ ok: true }));
    const saved = await appendConvMessage({ conversationId: conv.id, role: "assistant", body: r.reply, source: "bot", channelId: channel.id });
    await touchOutbound(conv.id, r.reply);
    await noteAiReply(conv.id);
    if (deferredToTeam(r)) await escalateConversation(conv.id);   // the reply said the team would confirm — tell them
    crmLines.push({ body: r.reply, direction: "outbound", via: "bot" });   // AI reply → LeadSquared, after the lines above
    // Return the saved message's id + timestamp so the widget seeds its dedup state
    // and the next poll won't re-render this same reply (the double-bubble bug).
    const answer = { id: saved?.id, at: saved?.createdAt, body: r.reply, from: "bot" };
    const messages = disclosed ? [{ id: disclosed.id ?? undefined, at: disclosed.at ?? undefined, body: disclosed.body, from: "bot" }, answer] : [answer];
    return NextResponse.json({ ok: true, reply: r.reply, messages, id: saved?.id, at: saved?.createdAt }, { headers: cors });
  });
}

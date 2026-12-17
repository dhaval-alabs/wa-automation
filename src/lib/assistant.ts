import {
  getConversation, getConvHistory, appendConvMessage, touchOutbound, setConversationStatus,
  claimReply, reflagReply, optoutSet, dailySentCount, noteAiReply,
} from "./store";
import { aiReplyPlan, noteAudienceSkip, planDetail, type AiReplyPlan } from "./aiaudienceplan";
import { onAiHandoff } from "./aihandoff";
import { generateReply, standaloneQuestion, deferredToTeam } from "./llm";
import { isAiEnabled } from "./messaging-settings";
import { sendText, sendCtaUrl } from "./whatsapp";
import type { ChannelCreds } from "./channels";
import { pushWaActivity } from "./leadsquared";
import { routeMessage, recordRagAnswer } from "./router";
import { auditReply } from "./guard/audit";
import { isAutoRouteEnabled, pickAgentForQuery } from "./aihub";
import { embedQuery } from "./kb";
import { setConversationAgent } from "./store";
import { getChannel, type Channel } from "./channels";
import { getDailyCap } from "./quota";
import { hasActiveDripEnrollment } from "./sequences";
import { visionInlineMime } from "./voice";
import { aiTenantId } from "./ai-tenant";

const WINDOW_MS = 24 * 60 * 60 * 1000;
const last10 = (p: string) => (p || "").replace(/\D/g, "").slice(-10);

export type RespondOutcome = "sent" | "escalated" | "skipped" | "failed";

// An explicit "talk to a human" request. Kept tight (a clear request to reach a
// person), so normal questions that merely contain "support"/"agent" don't trip
// it. Used to route straight to a human before any FAQ/cache/AI answer.
import { HUMAN_REQUEST_RE } from "./humanrequest";
import { discloseBeforeFirstAnswer } from "./aidisclosure";

// ── Smart send: answers that reference a link get a tappable URL button ──────
const URL_RE = /https?:\/\/[^\s)\]>"']+/;

function linkButtonLabel(url: string): string {
  const u = url.toLowerCase();
  if (u.includes("brochure") || u.endsWith(".pdf")) return "View brochure";
  if (u.includes("course") || u.includes("program")) return "View courses";
  if (u.includes("contact") || u.includes("wa.me")) return "Contact us";
  if (u.includes("apply") || u.includes("enroll") || u.includes("register")) return "Apply now";
  return "View details";
}

// The AI includes relevant KB links as bare URLs; turn the first one into a
// WhatsApp CTA button (cleaner + tappable). Falls back to plain text.
async function sendSmart(phone: string, text: string, channel?: ChannelCreds): Promise<{ id?: string; error?: string }> {
  const m = text.match(URL_RE);
  if (m) {
    const url = m[0].replace(/[.,;:!?]+$/, "");
    const body = text.replace(m[0], "").replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
    if (body) {
      const r = await sendCtaUrl(phone, body, linkButtonLabel(url), url, channel);
      if (!r.error) return r;          // cta failed (rare) → plain text below
    }
  }
  return sendText(phone, text, channel);
}

// Produces and sends one AI reply for a conversation. Safe to call from both the
// fire-and-forget worker and the cron sweep — claimReply ensures only one wins.
// `opts.plan`: the AI-audience decision when the caller already made it (the
// WhatsApp webhook decides before showing "typing…"); otherwise made here.
export async function respondToConversation(conversationId: string, opts: { plan?: AiReplyPlan } = {}): Promise<{ outcome: RespondOutcome; detail?: string }> {
  const conv = await getConversation(conversationId);
  if (!conv) return { outcome: "skipped", detail: "no conversation" };

  // Gating: global kill switch + the per-conversation bot toggle.
  // NOTE: an "escalated" chat is NO LONGER silenced. Escalation only FLAGS the chat
  // for a human; the bot keeps answering so the customer is never left waiting. The
  // moment a human replies (Team Inbox / CRM), bot_enabled flips off and the bot
  // steps aside. We only skip when the bot is explicitly off for this chat, or the
  // chat is paused.
  if (process.env.LLM_BOT_ENABLED === "false") return { outcome: "skipped", detail: "bot disabled" };
  // Global AI switch (Settings → AI auto-replies) — a human turned the AI off.
  if (!(await isAiEnabled())) return { outcome: "skipped", detail: "AI replies switched off" };
  // This is the WhatsApp reply pipeline. Instagram, Messenger and web-chat each
  // reply through their own webhook/endpoint, so the cron (which sweeps every
  // platform) must never send a WhatsApp message to a non-WhatsApp chat.
  if (conv.platform !== "whatsapp") return { outcome: "skipped", detail: `platform ${conv.platform}` };
  // Which business is answering — from the server's tenant context, never from
  // the request. No context (with isolation on), or a chat owned by a different
  // business than the context: refuse rather than answer one business's
  // customer from another's knowledge. The chat stays flagged, so that
  // business's own cron pass answers it.
  const tenantId = aiTenantId();
  if (!tenantId) return { outcome: "skipped", detail: "no business context" };
  if (conv.tenantId && conv.tenantId !== tenantId) return { outcome: "skipped", detail: "chat belongs to another business" };
  if (!conv.botEnabled || conv.status === "paused") return { outcome: "skipped", detail: `bot off / ${conv.status}` };

  // 24h customer-service window — free-form text only allowed within it.
  if (!conv.lastInboundAt || Date.now() - new Date(conv.lastInboundAt).getTime() > WINDOW_MS) {
    return { outcome: "skipped", detail: "outside 24h window" };
  }

  // Opt-out suppression + daily cap + active-drip check (parallel reads).
  const [optouts, sentToday, dailyCap, inSequence] = await Promise.all([optoutSet(), dailySentCount(), getDailyCap(), hasActiveDripEnrollment(conv.phone)]);
  if (optouts.has(last10(conv.phone))) return { outcome: "skipped", detail: "opted out" };
  if (sentToday >= dailyCap) return { outcome: "skipped", detail: "daily cap reached" };
  // A sequence is driving this contact → let the drip own the thread, no AI reply.
  if (inSequence) return { outcome: "skipped", detail: "in active sequence" };

  // Reply from the number this conversation lives on (env creds when unset).
  const channel: Channel | undefined = conv.channelId ? (await getChannel(conv.channelId)) ?? undefined : undefined;
  // Who the AI answers (aiaudience.ts): with no rules this is the chat's usual
  // agent and knowledge topic; with rules, a person they leave to the team is
  // not answered, and remembered so the backstop does not ask again.
  const plan = opts.plan ?? await aiReplyPlan(conv, channel);
  if (!plan.answer) {
    await noteAudienceSkip(conversationId);
    return { outcome: "skipped", detail: planDetail(plan) };
  }

  // Claim — only one runner proceeds.
  if (!(await claimReply(conversationId))) return { outcome: "skipped", detail: "already claimed" };

  try {
    const history = await getConvHistory(conversationId, 20);

    const lastUser = [...history].reverse().find(m => m.role === "user");
    const lastUserMsg = lastUser?.body ?? "";
    // When the newest message is a file the AI can SEE (image / PDF / video),
    // bypass the text-only Knowledge Router (FAQ + semantic cache) — the answer
    // depends on the file's contents, so it must go straight to the multimodal
    // model, and must never be served from (or written to) the text cache.
    const lastHasMedia = !!lastUser?.mediaUrl && !!visionInlineMime(lastUser.mediaType);

    // ── Explicit human-handoff request → route straight to a person, BEFORE the
    // FAQ/cache/AI layers. So "Talk to agent" always reaches a human instead of
    // being answered by a cached reply or restarting the qualification flow.
    if (HUMAN_REQUEST_RE.test(lastUserMsg)) {
      const handoff = "I've flagged this for our team — someone will follow up with you here. In the meantime, I'm happy to keep helping with any questions! 🙌";
      const sent = await sendText(conv.phone, handoff, channel);
      await setConversationStatus(conversationId, "escalated");
      if (sent.id) {
        await appendConvMessage({ conversationId, role: "assistant", body: handoff, metaId: sent.id, source: "bot", channelId: conv.channelId ?? null });
        await touchOutbound(conversationId, handoff);
        void pushWaActivity({ phone: conv.phone, direction: "outbound", body: handoff, via: "bot" });
        await noteAiReply(conversationId);
      }
      await onAiHandoff(conv, plan, { reason: "asked", question: lastUserMsg });
      return { outcome: "escalated", detail: "human requested" };
    }

    // The latest message as a question that stands on its own ("iski fees?" →
    // "What are the fees for the Data Science course?"). Worked out once and
    // used for agent routing, the FAQ, the shared cache — lookup AND write —
    // and retrieval, so a follow-up is never answered, or cached, as a bare
    // "fees?". The raw message still drives the memory layer and the language
    // of the reply. A file turn skips the text layers, so it is not worked out.
    const question = lastUserMsg && !lastHasMedia ? await standaloneQuestion(history) : lastUserMsg;

    // ── Auto agent routing FIRST — every message, before any answer layer, so
    // FAQ/cache replies also speak in the right persona and the conversation
    // switches the moment the topic changes. One embedding call, reused by the
    // semantic-cache layer below.
    // The plan carries the agent: an AI audience rule's choice, else the chat's
    // pin → the number's default → the active agent (aiaudienceplan.ts).
    let agentId = plan.agentId;
    // KB scope for this reply: a rule's topic, else flow-stamped conversation
    // tag → the channel's allocated KB → global. Threaded through the router
    // (cache suppression), RAG retrieval, and the cache write below so a
    // channel-scoped answer can never leak into (or out of) the global cache.
    const kbTag = plan.kbTag;
    let queryEmbedding: number[] | null = null;
    try {
      // A rule that chose the agent wins: topic routing must not switch a
      // customer the business sent to one agent over to another.
      if (lastUserMsg && !plan.lockAgent && await isAutoRouteEnabled()) {
        queryEmbedding = await embedQuery(question).catch(() => null);
        if (queryEmbedding) {
          const pick = await pickAgentForQuery(queryEmbedding, agentId);
          if (pick && pick.agentId !== agentId) {
            await setConversationAgent(conversationId, pick.agentId);
            agentId = pick.agentId;
            console.log(JSON.stringify({ tag: "agent_route", conversationId, to: pick.name, score: Number(pick.score.toFixed(3)) }));
          }
        }
      }
    } catch (e) { console.error("[assistant] auto-route:", e); }

    // Before the AI's FIRST answer here: one line saying it's an AI
    // (aidisclosure.ts). Its own message, so cached answers never carry it.
    const discloseFirst = () => discloseBeforeFirstAnswer(conv, lastUserMsg ?? "", async line => {
      const r = await sendText(conv.phone, line, channel);
      return { ok: !!r.id && !r.error, id: r.id ?? null };
    });

    // ── Knowledge Router: memory → FAQ → semantic cache. RAG only on miss. ──
    if (lastUserMsg && !lastHasMedia) {
      const routed = await routeMessage({ conversationId, phone: conv.phone, message: lastUserMsg, lookup: question, agentId, queryEmbedding, contactName: conv.name, primaryKbTag: kbTag, platform: conv.platform, tenantId });
      queryEmbedding = routed.queryEmbedding ?? queryEmbedding;
      if (routed.answer) {
        await discloseFirst();
        const sent = await sendSmart(conv.phone, routed.answer, channel);
        if (sent.error) { await reflagReply(conversationId); return { outcome: "failed", detail: sent.error }; }
        await appendConvMessage({ conversationId, role: "assistant", body: routed.answer, metaId: sent.id, source: "bot", channelId: conv.channelId ?? null });
        await touchOutbound(conversationId, routed.answer);
        void pushWaActivity({ phone: conv.phone, direction: "outbound", body: routed.answer, via: "bot" });
        await noteAiReply(conversationId);
        return { outcome: "sent", detail: `router:${routed.source}` };
      }
    }

    // ── RAG + agent persona + function-calling pipeline ──
    // Resolution: auto-routed/pinned agent → globally active agent.
    const result = await generateReply(history, conv.phone, agentId, kbTag, false, conv.platform, lastHasMedia ? undefined : question);

    if (result.escalate || !result.reply) {
      await setConversationStatus(conversationId, "escalated");
      // A function handoff supplies its own reply text; otherwise use the default.
      const handoff = result.reply ?? "Thanks for reaching out — I've flagged this for our team to follow up. Meanwhile, I'm happy to keep helping — what would you like to know?";
      const sent = await sendText(conv.phone, handoff, channel);
      if (sent.id) {
        await appendConvMessage({ conversationId, role: "assistant", body: handoff, metaId: sent.id, source: "bot", channelId: conv.channelId ?? null });
        await touchOutbound(conversationId, handoff);
        void pushWaActivity({ phone: conv.phone, direction: "outbound", body: handoff, via: "bot" });
        await noteAiReply(conversationId);
      }
      await onAiHandoff(conv, plan, { reason: "ai", question: lastUserMsg });
      return { outcome: "escalated", detail: result.reason };
    }

    await discloseFirst();
    const sent = await sendSmart(conv.phone, result.reply, channel);
    if (sent.error) { await reflagReply(conversationId); return { outcome: "failed", detail: sent.error }; }
    // Persist the reply WITH its grounding telemetry (coverage band + what the
    // firewall stripped/deferred) so KB gaps are visible after the fact.
    const saved = await appendConvMessage({
      conversationId, role: "assistant", body: result.reply, metaId: sent.id, source: "bot", channelId: conv.channelId ?? null,
      coverageBand: result.coverageBand, topSim: result.topSim,
      groundingDeferred: result.groundingActions?.some(a => a.disposition === "defer"),
      groundingStripped: result.groundingActions,
    });
    await touchOutbound(conversationId, result.reply);
    void pushWaActivity({ phone: conv.phone, direction: "outbound", body: result.reply, via: "bot" });
    await noteAiReply(conversationId);
    // The reply told the customer the team would confirm something it could not
    // verify — so tell the team. Escalation only flags the chat; the bot keeps
    // answering.
    if (deferredToTeam(result)) {
      await setConversationStatus(conversationId, "escalated");
      await onAiHandoff(conv, plan, { reason: "ai", question: lastUserMsg });
    }
    // Async semantic grounding audit — the reply is ALREADY sent, so this is off
    // the customer's hot path (adds zero reply latency; it only delays this
    // fire-and-forget worker, which already runs after the response). Catches
    // claims the deterministic firewall can't, and gates the cache so a flagged
    // answer never gets reused. The whole conversation is unaffected on any error.
    if (lastUserMsg && !lastHasMedia) {
      const verdict = await auditReply({
        conversationId, messageId: saved?.id, question: lastUserMsg, reply: result.reply,
        context: result.context ?? "", chunkSims: result.chunkSims, coverageBand: result.coverageBand,
        topSim: result.topSim, sanitizerActions: result.groundingActions,
      }).catch(() => null);
      // The shared cache replays this answer to OTHER customers, so it takes
      // only a reply that is reusable (llm.ts cacheable) AND that the audit
      // judged grounded. No verdict — audit off, failed or skipped — no cache:
      // before, a failed audit cached by default, and a shadow-mode audit never
      // gated the cache at all.
      if (result.cacheable && verdict?.grounded === true && verdict.shouldCache) {
        recordRagAnswer({ phone: conv.phone, question, answer: result.reply, queryEmbedding, contactName: conv.name, primaryKbTag: kbTag, tenantId });
      }
    }
    return { outcome: "sent" };
  } catch (err) {
    await reflagReply(conversationId);
    return { outcome: "failed", detail: err instanceof Error ? err.message : String(err) };
  }
}

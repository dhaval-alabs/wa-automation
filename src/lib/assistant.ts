import {
  getConversation, getConvHistory, appendConvMessage, touchOutbound, setConversationStatus,
  claimReply, reflagReply, optoutSet, dailySentCount,
} from "./store";
import { generateReply } from "./llm";
import { sendText } from "./whatsapp";
import { pushWaActivity } from "./leadsquared";

const WINDOW_MS = 24 * 60 * 60 * 1000;
function dailyLimit(): number { return parseInt(process.env.WA_DAILY_LIMIT ?? "900", 10); }
const last10 = (p: string) => (p || "").replace(/\D/g, "").slice(-10);

export type RespondOutcome = "sent" | "escalated" | "skipped" | "failed";

// Produces and sends one AI reply for a conversation. Safe to call from both the
// fire-and-forget worker and the cron sweep — claimReply ensures only one wins.
export async function respondToConversation(conversationId: string): Promise<{ outcome: RespondOutcome; detail?: string }> {
  const conv = await getConversation(conversationId);
  if (!conv) return { outcome: "skipped", detail: "no conversation" };

  // Gating: global kill switch, per-conversation toggle, status, and bot ownership.
  if (process.env.LLM_BOT_ENABLED === "false") return { outcome: "skipped", detail: "bot disabled" };
  if (!conv.botEnabled || conv.status !== "active") return { outcome: "skipped", detail: `status ${conv.status}` };

  // 24h customer-service window — free-form text only allowed within it.
  if (!conv.lastInboundAt || Date.now() - new Date(conv.lastInboundAt).getTime() > WINDOW_MS) {
    return { outcome: "skipped", detail: "outside 24h window" };
  }

  // Opt-out suppression.
  const optouts = await optoutSet();
  if (optouts.has(last10(conv.phone))) return { outcome: "skipped", detail: "opted out" };

  // Daily cap.
  if ((await dailySentCount()) >= dailyLimit()) return { outcome: "skipped", detail: "daily cap reached" };

  // Claim — only one runner proceeds.
  if (!(await claimReply(conversationId))) return { outcome: "skipped", detail: "already claimed" };

  try {
    const history = await getConvHistory(conversationId, 20);
    const result = await generateReply(history);

    if (result.escalate || !result.reply) {
      await setConversationStatus(conversationId, "escalated");
      const handoff = "Thanks for reaching out — I'm connecting you with a team member who'll reply shortly.";
      const sent = await sendText(conv.phone, handoff);
      if (sent.id) {
        await appendConvMessage({ conversationId, role: "assistant", body: handoff, metaId: sent.id, source: "bot" });
        await touchOutbound(conversationId, handoff);
        void pushWaActivity({ phone: conv.phone, direction: "outbound", body: handoff, via: "bot" });
      }
      return { outcome: "escalated", detail: result.reason };
    }

    const sent = await sendText(conv.phone, result.reply);
    if (sent.error) { await reflagReply(conversationId); return { outcome: "failed", detail: sent.error }; }
    await appendConvMessage({ conversationId, role: "assistant", body: result.reply, metaId: sent.id, source: "bot" });
    await touchOutbound(conversationId, result.reply);
    void pushWaActivity({ phone: conv.phone, direction: "outbound", body: result.reply, via: "bot" });
    return { outcome: "sent" };
  } catch (err) {
    await reflagReply(conversationId);
    return { outcome: "failed", detail: err instanceof Error ? err.message : String(err) };
  }
}

// The one tool in this slice that reaches a real person.
//
// It is Ring 2 — a single open conversation, which is a counsellor's
// ordinary work and whose blast radius is one human. Anything that reaches
// many people goes through a proposal instead.
//
// What it refuses matters more than what it does:
//
//   · OUTSIDE THE 24-HOUR WINDOW WhatsApp rejects a free-form message. Left
//     to Meta, the agent sees an opaque error code and will usually retry.
//     Said here, it learns the actual rule and can suggest a template.
//   · AN OPTED-OUT CONTACT is never messaged, whoever asks. The suppression
//     list is not advisory.
//   · A DROPPED MESSAGE IS NOT A SENT ONE. Meta accepts and silently drops
//     under the per-recipient cap (131049), so a wamid is not proof; an
//     error from the send is reported as a failure and nothing is logged.
import type { McpTool } from "../registry";
import { getConversationByPhone, isOptedOut, touchOutbound, appendConvMessage } from "../../store";
import { sendText } from "../../whatsapp";
import { credsFor } from "../../channels";

/** WhatsApp's customer-service window. */
const WINDOW_MS = 24 * 60 * 60 * 1000;

const str = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v.trim() : null);

const windowOpen = (lastInboundAt: string | null | undefined): boolean => {
  if (!lastInboundAt) return false;
  const t = new Date(lastInboundAt).getTime();
  return Number.isFinite(t) && Date.now() - t < WINDOW_MS;
};

export const CHAT_WRITE_TOOLS: McpTool[] = [
  {
    name: "chats_send",
    scope: "crm",
    description:
      "Send one WhatsApp message to one contact, in reply to a conversation they started. " +
      "Only works inside WhatsApp's 24-hour window — i.e. the contact has written to you in the last day. " +
      "Outside it, nothing is sent and the reason is returned.",
    inputSchema: {
      type: "object",
      properties: {
        phone: { type: "string", description: "International form, e.g. 919876543210" },
        text: { type: "string", description: "The message. Plain text." },
        idempotency_key: { type: "string", description: "Pass the same value to retry safely; the message is sent once." },
      },
      required: ["phone", "text"],
    },
    async run(args) {
      const phone = str(args.phone);
      if (!phone) throw new Error("phone is required");
      const text = str(args.text);
      if (!text) throw new Error("text is required");

      if (await isOptedOut(phone)) {
        return { sent: false, reason: "This contact has opted out of WhatsApp messages. Call them instead." };
      }

      const conv = await getConversationByPhone(phone);
      if (!conv) {
        return { sent: false, reason: "There is no conversation with this number yet. A contact has to write to you first." };
      }
      if (!windowOpen(conv.lastInboundAt)) {
        return {
          sent: false,
          reason: "WhatsApp's 24-hour window has closed for this contact — a free-form message would be rejected. An approved template is the only way to reach them now.",
        };
      }

      const creds = await credsFor(conv.channelId).catch(() => undefined);
      const res = await sendText(phone, text, creds);
      if (res.error || !res.id) {
        // Meta accepting is not Meta delivering, and an error here is the
        // one signal we get. Logging the message anyway would show the
        // counsellor a reply the lead never received.
        return { sent: false, reason: res.error ?? "WhatsApp did not accept the message." };
      }

      await appendConvMessage({
        conversationId: conv.id, role: "assistant", body: text,
        source: "agent", metaId: res.id, channelId: conv.channelId,
      });
      await touchOutbound(conv.id, text);
      return { sent: true, phone, message_id: res.id };
    },
  },
];

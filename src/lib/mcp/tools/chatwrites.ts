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
import { resolveToolChannel } from "../channel";

/** WhatsApp's customer-service window. */
const WINDOW_MS = 24 * 60 * 60 * 1000;

/**
 * A supplied-but-wrong type is reported as such.
 *
 * `str()` returning null for a number meant a model passing
 * `{phone: 919876543210}` — an extremely common mistake — was told "phone
 * is required". That is not what went wrong, and it invites an identical
 * retry.
 */
const required = (v: unknown, field: string): string => {
  if (typeof v === "string" && v.trim()) return v.trim();
  if (v === undefined || v === null || v === "") throw new Error(`${field} is required`);
  throw new Error(`${field} must be a string, not ${Array.isArray(v) ? "an array" : typeof v}`);
};

const windowOpen = (lastInboundAt: string | null | undefined): boolean => {
  if (!lastInboundAt) return false;
  const t = new Date(lastInboundAt).getTime();
  if (!Number.isFinite(t)) return false;
  const age = Date.now() - t;
  // A FUTURE timestamp gives a negative age, which "age < WINDOW_MS" happily
  // accepts — so one bad import or a skewed clock would hold the window open
  // for ever. Not attacker-reachable today, since touchInbound stamps it
  // server-side, but nothing enforces that.
  return age >= 0 && age < WINDOW_MS;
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
      const asked = required(args.phone, "phone");
      const text = required(args.text, "text");

      if (await isOptedOut(asked)) {
        return { sent: false, reason: "This contact has opted out of WhatsApp messages. Call them instead." };
      }

      const conv = await getConversationByPhone(asked);
      if (!conv) {
        return { sent: false, reason: "There is no conversation with this number yet. A contact has to write to you first." };
      }

      // Instagram and Messenger threads live in the same table, keyed by a
      // numeric IGSID/PSID that looks like a phone number. Pushed through
      // the WhatsApp Cloud API they are ACCEPTED and silently dropped — the
      // 131049 pattern — so the tool would report success for a message
      // nobody received.
      const platform = (conv as { platform?: string }).platform ?? "whatsapp";
      if (platform !== "whatsapp") {
        return { sent: false, reason: `That conversation is on ${platform}, and this tool only sends on WhatsApp.` };
      }

      // From here on, the number the checks ran against — not the caller's
      // spelling. " +91 98765-43210 " passed the opt-out and window checks
      // as 919876543210 and was then handed to Meta verbatim.
      const phone = conv.phone;

      if (!windowOpen(conv.lastInboundAt)) {
        return {
          sent: false,
          reason: "WhatsApp's 24-hour window has closed for this contact — a free-form message would be rejected. An approved template is the only way to reach them now.",
        };
      }

      // Same rule as every other tool: a conversation whose channel row is
      // gone (or null) must NOT reply from the platform's own number.
      const ch = await resolveToolChannel(conv.channelId);
      if (ch.error) return { sent: false, reason: ch.error };
      const res = await sendText(phone, text, ch.creds);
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

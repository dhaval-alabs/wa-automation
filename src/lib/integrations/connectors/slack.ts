// Slack: alerts in a channel, through an Incoming Webhook.
//
// The webhook URL is the whole credential — whoever holds it can post to that
// channel — so it is stored encrypted like any other secret. And only Slack's
// own address is accepted: this is a URL the server POSTs to, and a pasted
// internal address must not turn Mindbird into a way of reaching it.
//
// Facts relied on (api.slack.com/messaging/webhooks): POST JSON {text}; 200
// "ok"; 400 invalid_payload / no_text, 403 invalid_token / action_prohibited,
// 404 no_service (the webhook was removed), 410 channel_is_archived. Message
// text is mrkdwn, where &, < and > must be escaped — which is also what stops a
// lead writing <!channel> from pinging the whole channel.

import { DeliveryError, failed, unreachable, type OutboundEvent, type OutboundProvider } from "../delivery";
import { channelLabel } from "../../channel-label";

/** The webhook URL when it is Slack's, else null. */
export function slackWebhookUrl(raw: string | undefined): string | null {
  let u: URL;
  try { u = new URL((raw ?? "").trim()); } catch { return null; }
  if (u.protocol !== "https:" || u.hostname !== "hooks.slack.com" || u.port || u.username || u.password) return null;
  if (!/^\/services\/[A-Za-z0-9/_-]+$/.test(u.pathname)) return null;
  return u.toString();
}

export const escapeSlack = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

const where = (e: OutboundEvent) => (e.leadForm ? "a Facebook / Instagram lead form" : channelLabel(e.platform));

/** The alert as the team reads it. */
export function slackText(e: OutboundEvent, portalUrl: string | null): string {
  const who = escapeSlack(e.name.trim() || (e.phone ? `+${e.phone}` : "Someone"));
  const phone = e.phone && e.name.trim() ? ` (+${e.phone})` : "";
  const quote = e.text?.trim() ? `\n>${escapeSlack(e.text.trim().slice(0, 300)).replace(/\n/g, "\n>")}` : "";
  const link = portalUrl ? `\n<${portalUrl}|Open Mindbird>` : "";
  switch (e.key) {
    case "lead.created":
      return `:wave: *New lead* from ${where(e)}: ${who}${phone}${quote}${link}`;
    case "chat.escalated":
      return `:raising_hand: *A chat needs a person*: ${who}${phone} on ${where(e)}${quote}${link}`;
    case "contact.opted_out":
      return `:no_entry_sign: *Opted out*: ${who}${phone}${e.reason ? ` (${escapeSlack(e.reason)})` : ""}. They are left out of broadcasts from now on.${link}`;
    case "lead.stage_changed":
      return `:arrows_counterclockwise: *Stage changed*: ${who}${phone}${e.stage ? ` is now "${escapeSlack(e.stage)}"` : ""}${link}`;
  }
}

async function post(url: string, text: string): Promise<Response> {
  return fetch(url, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ text }),
    redirect: "error", signal: AbortSignal.timeout(8000),
  }).catch(err => unreachable("Slack", err));
}

/** Slack's refusal, in words a business can act on. */
function refusal(status: number): string {
  if (status === 403 || status === 404) return "Slack does not recognise this webhook URL. It may have been removed: create a new one and paste it here.";
  if (status === 410) return "That Slack channel is archived. Create a webhook for another channel and paste it here.";
  return `Slack answered HTTP ${status}. Check the webhook URL and try again.`;
}

export const slackProvider: OutboundProvider = {
  async connect({ secrets }) {
    const url = slackWebhookUrl(secrets.webhookUrl);
    if (!url) return { ok: false, detail: "That is not a Slack webhook URL. It starts with https://hooks.slack.com/services/" };
    try {
      const res = await post(url, ":white_check_mark: Mindbird is connected. New leads, chats that need a person and opt-outs will be posted here.");
      return res.ok
        ? { ok: true, detail: "Connected. Mindbird posted a message in your Slack channel to confirm." }
        : { ok: false, detail: refusal(res.status) };
    } catch (err) {
      return { ok: false, detail: err instanceof Error ? err.message : String(err) };
    }
  },

  async send({ event, secrets, portalUrl }) {
    const url = slackWebhookUrl(secrets.webhookUrl);
    if (!url) throw new DeliveryError("The saved Slack webhook URL is not a hooks.slack.com address. Paste it again in the settings.");
    const res = await post(url, slackText(event, portalUrl));
    if (!res.ok) {
      if (res.status === 403 || res.status === 404 || res.status === 410) throw new DeliveryError(refusal(res.status));
      failed("Slack", res.status, await res.text().catch(() => ""));
    }
    return { sent: true, detail: "Posted to Slack." };
  },
};

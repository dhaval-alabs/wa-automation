import { insertLog, optoutSet } from "./store";

const GRAPH = "https://graph.facebook.com/v22.0";
const MSG_DELAY_MS = 100;   // ~10 msg/s
const BATCH_SIZE = 30;
const BATCH_PAUSE_MS = 3000;

export function getCreds() {
  return {
    token: process.env.META_WA_ACCESS_TOKEN,
    phoneId: process.env.META_WA_PHONE_NUMBER_ID,
    wabaId: process.env.META_WA_WABA_ID,
  };
}

const last10 = (p: string) => (p || "").replace(/\D/g, "").slice(-10);
const firstName = (n: string) => (n || "").trim().split(/\s+/)[0] || "";

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

export interface SendResult { sentCount: number; failedCount: number; skippedCount: number; errors: string[] }

// Sends a template to a batch of recipients, logging each to wa_send_log.
// Skips opted-out numbers. Returns aggregate counts.
export async function sendCampaign(params: {
  campaignId: string;
  templateName: string;
  languageCode: string;
  variables: string[];
  recipients: { phone: string; fullName: string }[];
  headerImageUrl?: string | null;
}): Promise<SendResult> {
  const { token, phoneId } = getCreds();
  if (!token || !phoneId) return { sentCount: 0, failedCount: params.recipients.length, skippedCount: 0, errors: ["WhatsApp credentials not configured"] };

  const optouts = await optoutSet();
  const errors: string[] = [];
  let sentCount = 0, failedCount = 0, skippedCount = 0, consecutiveErrors = 0;
  const log: Parameters<typeof insertLog>[0] = [];

  for (let i = 0; i < params.recipients.length; i++) {
    const r = params.recipients[i];
    const digitsPhone = (r.phone || "").replace(/\D/g, "");
    if (optouts.has(last10(r.phone))) {
      skippedCount++;
      log.push({ campaignId: params.campaignId, phone: digitsPhone, recipientName: r.fullName, status: "skipped", errorDetail: "opted out" });
      continue;
    }

    // Substitute {name} per recipient.
    const vars = params.variables.map(v => v.replace(/\{name\}/gi, firstName(r.fullName)));
    const components: unknown[] = [];
    if (params.headerImageUrl) components.push({ type: "header", parameters: [{ type: "image", image: { link: params.headerImageUrl } }] });
    if (vars.length) components.push({ type: "body", parameters: vars.map(t => ({ type: "text", text: t })) });

    try {
      const res = await fetch(`${GRAPH}/${phoneId}/messages`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          messaging_product: "whatsapp",
          to: digitsPhone,
          type: "template",
          template: { name: params.templateName, language: { code: params.languageCode }, ...(components.length ? { components } : {}) },
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data?.messages?.[0]?.id) {
        sentCount++; consecutiveErrors = 0;
        log.push({ campaignId: params.campaignId, phone: digitsPhone, recipientName: r.fullName, status: "sent", metaMessageId: data.messages[0].id });
      } else {
        failedCount++; consecutiveErrors++;
        const msg = data?.error?.message || `HTTP ${res.status}`;
        if (errors.length < 5) errors.push(msg);
        log.push({ campaignId: params.campaignId, phone: digitsPhone, recipientName: r.fullName, status: "failed", errorDetail: msg });
      }
    } catch (err) {
      failedCount++; consecutiveErrors++;
      const msg = err instanceof Error ? err.message : String(err);
      if (errors.length < 5) errors.push(msg);
      log.push({ campaignId: params.campaignId, phone: digitsPhone, recipientName: r.fullName, status: "failed", errorDetail: msg });
    }

    // Abort early if Meta is rejecting everything (bad token/template).
    if (consecutiveErrors >= 5) { errors.push("Aborted after 5 consecutive failures"); break; }

    await sleep(MSG_DELAY_MS);
    if ((i + 1) % BATCH_SIZE === 0) await sleep(BATCH_PAUSE_MS);
  }

  await insertLog(log).catch(() => undefined);
  return { sentCount, failedCount, skippedCount, errors };
}

export interface WaTemplate { name: string; status: string; language: string; category: string; components: { type: string; format?: string; text?: string }[] }

export async function fetchTemplates(): Promise<WaTemplate[]> {
  const { token, wabaId } = getCreds();
  if (!token || !wabaId) throw new Error("Missing META_WA_ACCESS_TOKEN / META_WA_WABA_ID");
  const res = await fetch(`${GRAPH}/${wabaId}/message_templates?fields=name,status,language,category,components&limit=200`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data?.error?.message || `HTTP ${res.status}`);
  return (data.data ?? []) as WaTemplate[];
}

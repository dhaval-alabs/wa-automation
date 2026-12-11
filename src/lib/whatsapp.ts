import { insertLog, optoutSet } from "./store";
import { platformCredsAllowed } from "./platformcreds";
import { COMPANY_TENANT_ID } from "./tenant";
import { consentMissing } from "./audience";
import { db } from "./supabase";
import { hasDetailTokens, hasFileTokens, detailsByPhone, fillDetails, missingReason, detailLabel, type DetailSource } from "./contactdetails";
import { templatePlaceholders, bodyParameters, paramText, isNamedFormat, bodyVariableError } from "./template-params";
import { fillBody } from "./templatepreview";
import { getTrackedUrls, mintLinks } from "./links";
import { enqueueCrmSyncBatch } from "./leadsquared";
import type { ChannelCreds } from "./channels";

import { sendBlockedReason } from "./sendgate";
import { extFetch, TIMEOUT } from "./extfetch";

const GRAPH = "https://graph.facebook.com/v22.0";
const MSG_DELAY_MS = 100;   // ~10 msg/s
const BATCH_SIZE = 30;
const BATCH_PAUSE_MS = 3000;

// Channel creds when provided (multi-number mode), else the env single-number setup.
export function getCreds(channel?: ChannelCreds) {
  if (channel?.token && channel?.phoneId) {
    return { token: channel.token, phoneId: channel.phoneId, wabaId: channel.wabaId, appId: channel.appId ?? process.env.META_WA_APP_ID };
  }
  // The env number is the company's; another workspace gets nothing (platformcreds.ts).
  // Nor does another business's own number that is missing its token or phone
  // id (a web-chat or Instagram row, a half-saved number): that used to fall
  // through to the company's number in any work with no signed-in caller — a
  // webhook, a cron pass — and send B's customer a message from the company.
  const owner = (channel as { tenantId?: string | null } | undefined)?.tenantId;
  if (!platformCredsAllowed() || (owner && owner !== COMPANY_TENANT_ID)) return { token: undefined, phoneId: undefined, wabaId: undefined, appId: process.env.META_WA_APP_ID };
  return {
    token: process.env.META_WA_ACCESS_TOKEN,
    phoneId: process.env.META_WA_PHONE_NUMBER_ID,
    wabaId: process.env.META_WA_WABA_ID,
    appId: process.env.META_WA_APP_ID,
  };
}

/**
 * Credentials for a WABA-scoped operation. Templates live on the WABA, not
 * on the phone number.
 *
 * getCreds is the wrong tool for these, twice over. It requires a phoneId
 * that a template call does not use, and when the channel is missing ANY
 * required field it falls back to the environment account WHOLESALE — so a
 * channel with a perfectly good token and WABA quietly lists and creates
 * templates on somebody else's business account.
 *
 * That is not theoretical. Nine RNR templates were approved on the env
 * account this way, because the caller built a channel object with
 * `phoneNumberId` where the type says `phoneId`. Nothing threw. The
 * templates simply appeared on the wrong WABA, and the sequence that needed
 * them reported them as unapproved — which was true, on the number it
 * actually had to send from.
 *
 * So: a channel that was explicitly given is USED, and missing fields are an
 * error the caller is told about. The environment is the fallback only when
 * no channel was named at all.
 */
export function wabaCreds(
  // Partial on purpose: a template call needs the token and the WABA, and
  // saying so in the signature is what stops a caller reaching for getCreds
  // and its phoneId. A Channel row can also carry a null phone_number_id
  // despite the type, which is the same shape arriving from the database.
  channel?: Partial<ChannelCreds> | null,
): { token?: string; wabaId?: string; appId?: string } {
  if (channel) {
    return {
      token: channel.token || undefined,
      wabaId: channel.wabaId || undefined,
      appId: channel.appId ?? process.env.META_WA_APP_ID,
    };
  }
  if (!platformCredsAllowed()) return { token: undefined, wabaId: undefined, appId: process.env.META_WA_APP_ID };
  return {
    token: process.env.META_WA_ACCESS_TOKEN,
    wabaId: process.env.META_WA_WABA_ID,
    appId: process.env.META_WA_APP_ID,
  };
}

// Download an inbound media file (e.g. a voice note) by its media id. Meta gives
// a media id on the webhook; we resolve it to a short-lived URL, then fetch the
// bytes (both calls need the access token). Returns null on any failure so voice
// transcription can degrade gracefully. Capped at 25 MB (WhatsApp's media limit).
export async function downloadMedia(mediaId: string, channel?: ChannelCreds): Promise<{ data: Buffer; mimeType: string } | null> {
  const { token } = getCreds(channel);
  if (!token || !mediaId) return null;
  try {
    const meta = await extFetch(`${GRAPH}/${mediaId}`, { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(8000) });
    if (!meta.ok) return null;
    const { url, mime_type } = (await meta.json()) as { url?: string; mime_type?: string };
    if (!url) return null;
    const bin = await extFetch(url, { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(15000) });
    if (!bin.ok) return null;
    const buf = Buffer.from(await bin.arrayBuffer());
    if (buf.length > 25 * 1024 * 1024) return null;
    return { data: buf, mimeType: mime_type ?? "audio/ogg" };
  } catch {
    return null;
  }
}

// Show a "typing…" indicator to the user while we compose a reply. Sent with
// the read receipt for the inbound message; Meta displays it for up to ~25s or
// until our next message arrives. Fire-and-forget — never blocks the reply.
export async function sendTypingIndicator(messageId: string, channel?: ChannelCreds): Promise<void> {
  const { token, phoneId } = getCreds(channel);
  if (!token || !phoneId || !messageId) return;
  try {
    await extFetch(`${GRAPH}/${phoneId}/messages`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ messaging_product: "whatsapp", status: "read", message_id: messageId, typing_indicator: { type: "text" } }),
    });
  } catch { /* best-effort */ }
}

const last10 = (p: string) => (p || "").replace(/\D/g, "").slice(-10);
const firstName = (n: string) => (n || "").trim().split(/\s+/)[0] || "";

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

export interface SendResult {
  sentCount: number; failedCount: number; skippedCount: number;
  errors: string[];
  // Why recipients were held back, grouped and counted ("12 opted out").
  // A send that reaches nobody because everyone was skipped is not an error at
  // Meta, so without this the caller has nothing to show but "Sent to 0".
  skipReasons: string[];
  // How many recipients, from the front of the list, were dealt with (sent,
  // failed or skipped, each with a log row). The rest were never tried and
  // must stay queued: the drain used to mark a whole chunk "sent" after an
  // early stop, and everyone past the stop was lost (audit WABA-003).
  attempted?: number;
  // Why sending stopped before the end of the list, when it did.
  stopped?: string;
}

// Meta errors that are about the whole account or app, not the recipient: a
// dead or revoked token (190), and the throughput / rate limits (4, 80007,
// 130429). Trying the next person only spends them on the same refusal, so the
// send stops at once and the person it was on stays queued (audit WABA-010).
export const ACCOUNT_STOP_CODES = new Set([190, 4, 80007, 130429]);

// Meta requires opt-in before a MARKETING template, but a UTILITY or
// AUTHENTICATION message (an OTP, an order update) must still go out — gating
// those on marketing consent would break them. So the gate needs the category.
//
// Cached in wa_template_meta because otherwise every broadcast would re-ask
// Meta. Unknown resolves to MARKETING deliberately: that is fail-CLOSED, and it
// costs nothing operationally because a contact WITH consent sends either way —
// only unconsented recipients are affected, which is the whole point.
// What a send needs to know about a template: its category (for the consent
// gate) and its body placeholders (for the parameter payload).
//
// The placeholders cannot be cached under the category's DB row, because they
// are what decides POSITIONAL vs NAMED and getting that wrong is a hard Meta
// rejection ((#132000)). So they come from the live definition, and the DB row
// stays the fallback for the category alone when Meta is unreachable. One Graph
// call per campaign, not per recipient.
async function templateSpec(name: string, language: string | undefined, channel?: ChannelCreds): Promise<{ category: string; tokens: string[] }> {
  let cachedCategory: string | undefined;
  try {
    const cached = await db().from("wa_template_meta").select("category").eq("template_name", name).maybeSingle();
    cachedCategory = cached.data?.category as string | undefined;
  } catch { /* fall through to Meta */ }

  try {
    const list = await fetchTemplates(channel);
    // Prefer the exact language; a template name can exist in several.
    const found = list.find(t => t.name === name && (!language || t.language === language))
      ?? list.find(t => t.name === name);
    if (!found) return { category: cachedCategory ?? "MARKETING", tokens: [] };
    const body = (found.components ?? []).find(c => c.type === "BODY");
    const tokens = templatePlaceholders((body as { text?: string } | undefined)?.text);
    const category = found.category ?? cachedCategory ?? "MARKETING";
    if (found.category && found.category !== cachedCategory) {
      // Best-effort: a failed cache write must not stop a send.
      await db().from("wa_template_meta")
        .upsert({ template_name: name, category: found.category, updated_at: new Date().toISOString() },
                { onConflict: "tenant_id,template_name" })
        .then(() => {}, () => {});
    }
    return { category, tokens };
  } catch {
    // Unknown resolves to MARKETING deliberately: that is fail-CLOSED for the
    // consent gate. No tokens means the send goes out as it always did.
    return { category: cachedCategory ?? "MARKETING", tokens: [] };
  }
}

// Sends a template to a batch of recipients, logging each to wa_send_log.
// Skips opted-out numbers. Returns aggregate counts.
export async function sendCampaign(params: {
  campaignId: string;
  templateName: string;
  languageCode: string;
  variables: string[];
  recipients: { phone: string; fullName: string; variables?: string[] }[];
  headerImageUrl?: string | null;
  channel?: ChannelCreds;
}): Promise<SendResult> {
  // Subscription gate, in SendResult shape so the broadcast UI reports it
  // as a skip reason rather than silently sending nothing.
  const blocked = await sendBlockedReason();
  if (blocked) return { sentCount: 0, failedCount: 0, skippedCount: params.recipients.length, errors: [blocked], skipReasons: [], attempted: 0, stopped: blocked };
  const { token, phoneId } = getCreds(params.channel);
  if (!token || !phoneId) return { sentCount: 0, failedCount: params.recipients.length, skippedCount: 0, errors: ["WhatsApp credentials not configured"], skipReasons: [], attempted: 0, stopped: "WhatsApp credentials not configured" };

  // An unreadable suppression list is not an empty one. Reading it as empty
  // messaged people who had asked us to stop (audit WABA-005); now everyone
  // in this send is held back with the reason, like a failed opt-in check.
  let optoutUnknown = false;
  const optouts = await optoutSet().catch(() => { optoutUnknown = true; return new Set<string>(); });
  // Consent gate. Two independent checks must BOTH pass for a marketing send:
  // the number is not on the suppression list (optouts), and we hold a record of
  // opt-in (consentMissing). Meta exposes no API to verify opt-in, so the record
  // is ours — see audience.ts and migration 0071.
  const spec = await templateSpec(params.templateName, params.languageCode, params.channel);
  const category = spec.category.toUpperCase();
  const gateConsent = category === "MARKETING";
  // A lookup that fails holds every marketing recipient back. It used to read
  // as "nobody is missing consent" and send to all of them — the one outcome
  // the gate exists to prevent. Skipped with the reason, so the report says it.
  let consentUnknown = false;
  const noConsent = gateConsent
    ? await consentMissing(params.recipients.map(r => r.phone)).catch(() => { consentUnknown = true; return new Set<string>(); })
    : new Set<string>();
  // Blanks filled from each person's details (contactdetails.ts). Most are
  // filled when the send starts; whoever is still unfilled is looked up here,
  // in one read for the chunk. An unreadable lookup holds them back, like the
  // opt-out and opt-in checks above: never sent with an empty blank.
  const unfilled = params.recipients.filter(r => hasDetailTokens(r.variables ?? params.variables));
  let detailsUnknown = false;
  const details: Map<string, DetailSource> = unfilled.length
    ? await detailsByPhone(unfilled.map(r => r.phone)).catch(() => { detailsUnknown = true; return new Map<string, DetailSource>(); })
    : new Map();
  const errors: string[] = [];
  const skips = new Map<string, number>();
  const skip = (why: string) => skips.set(why, (skips.get(why) ?? 0) + 1);
  let sentCount = 0, failedCount = 0, skippedCount = 0, consecutiveErrors = 0;
  let attempted = 0;
  let stopped: string | undefined;
  const log: Parameters<typeof insertLog>[0] = [];
  // ── Each row is saved the moment its send returns ─────────────────────────
  //
  // The batch used to be saved once, after the LAST message. A send takes
  // about a second, and Meta's "failed" callback (131049, the marketing
  // limit) comes back in about one: for every early recipient it found no row,
  // updated nothing, and was lost, so the row was then saved as "sent" and
  // stayed "sent" for ever with no reason. 49.6% of the messages Meta accepted
  // in the 30 days to 7 Dec 2026 still read "sent" a day later.
  const record = async (entry: Parameters<typeof insertLog>[0][number]) => {
    log.push(entry);
    // One retry, then say so. A row that is never saved is a person the
    // reports never show (audit WABA-007). The phone's last 4 digits only.
    try { await insertLog([entry]); }
    catch {
      try { await insertLog([entry]); }
      catch (e) {
        console.error(JSON.stringify({
          tag: "send_log_not_saved", campaign: entry.campaignId, status: entry.status,
          phone: `…${(entry.phone ?? "").slice(-4)}`, error: e instanceof Error ? e.message : String(e),
        }));
      }
    }
  };

  // Click tracking: templates submitted with "Enable click tracking" have their
  // URL buttons pointing at {SITE}/r/{{1}} — each recipient gets a unique code.
  const trackedUrls = await getTrackedUrls(params.templateName).catch(() => []);

  for (let i = 0; i < params.recipients.length; i++) {
    const r = params.recipients[i];
    const digitsPhone = (r.phone || "").replace(/\D/g, "");
    if (optoutUnknown) {
      skippedCount++; skip("opt-out check failed"); attempted++;
      await record({ at: new Date().toISOString(), campaignId: params.campaignId, phone: digitsPhone, recipientName: r.fullName, status: "skipped", errorDetail: "opt-out check failed" });
      continue;
    }
    if (optouts.has(last10(r.phone))) {
      attempted++;
      skippedCount++; skip("opted out");
      await record({ at: new Date().toISOString(), campaignId: params.campaignId, phone: digitsPhone, recipientName: r.fullName, status: "skipped", errorDetail: "opted out" });
      continue;
    }
    // Skipped, never failed: nothing went wrong technically — we are choosing
    // not to send. The reason is recorded per recipient so the delivery report
    // shows exactly who was held back and why.
    if (consentUnknown) {
      skippedCount++; skip("opt-in check failed"); attempted++;
      await record({ at: new Date().toISOString(), campaignId: params.campaignId, phone: digitsPhone, recipientName: r.fullName, status: "skipped", errorDetail: "opt-in check failed" });
      continue;
    }
    if (noConsent.has(last10(r.phone))) {
      skippedCount++; skip("no opt-in on record"); attempted++;
      await record({ at: new Date().toISOString(), campaignId: params.campaignId, phone: digitsPhone, recipientName: r.fullName, status: "skipped", errorDetail: "no opt-in on record" });
      continue;
    }

    // A recipient's own values (one broadcast, each student's amount) win over
    // the campaign's; {name} is swapped per recipient either way.
    let own = r.variables ?? params.variables;
    if (hasDetailTokens(own)) {
      const why = detailsUnknown ? "details check failed" : null;
      const f = why ? null : fillDetails(own, details.get(last10(r.phone)) ?? null);
      const reason = why ?? (f!.missing.length ? missingReason(f!.missing) : null);
      if (reason) {
        skippedCount++; skip(reason); attempted++;
        await record({ at: new Date().toISOString(), campaignId: params.campaignId, phone: digitsPhone, recipientName: r.fullName, status: "skipped", errorDetail: reason });
        continue;
      }
      own = f!.values;
    }
    // A blank from a column of the uploaded file is filled on the broadcast
    // screen, per person. One still unfilled here is never sent as text.
    if (hasFileTokens(own)) {
      const reason = "missing a value from the uploaded file";
      skippedCount++; skip(reason); attempted++;
      await record({ at: new Date().toISOString(), campaignId: params.campaignId, phone: digitsPhone, recipientName: r.fullName, status: "skipped", errorDetail: reason });
      continue;
    }
    const vars = own.map(v => v.replace(/\{name\}/gi, firstName(r.fullName)));
    const components: unknown[] = [];
    if (params.headerImageUrl) components.push({ type: "header", parameters: [{ type: "image", image: { link: params.headerImageUrl } }] });
    // NAMED templates need each value tagged with its placeholder name; sending
    // a bare positional array gets (#132000) even when the count is right.
    const bodyParams = bodyParameters(vars, spec.tokens);
    if (bodyParams.length) components.push({ type: "body", parameters: bodyParams });
    if (trackedUrls.length) {
      // The template's URL button is dynamic ({SITE}/r/{{1}}), so Meta requires a
      // parameter either way — fall back to "0" (redirects to the site home) if
      // minting fails so the send still goes through.
      const codes = await mintLinks({ campaignId: params.campaignId, phone: digitsPhone, tracked: trackedUrls })
        .catch(() => trackedUrls.map(t => ({ index: t.index, code: "0" })));
      for (const c of codes) {
        components.push({ type: "button", sub_type: "url", index: String(c.index), parameters: [{ type: "text", text: c.code }] });
      }
    }

    try {
      const res = await extFetch(`${GRAPH}/${phoneId}/messages`, {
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
        sentCount++; consecutiveErrors = 0; attempted++;
        await record({ at: new Date().toISOString(), campaignId: params.campaignId, phone: digitsPhone, recipientName: r.fullName, status: "sent", metaMessageId: data.messages[0].id });
      } else if (ACCOUNT_STOP_CODES.has(metaErrorCode(data) ?? -1)) {
        // Not this person's failure: leave them, and everyone after, queued.
        const msg = data?.error?.message || `HTTP ${res.status}`;
        stopped = `Stopped: Meta refused the send for the whole number (${metaErrorCode(data)}: ${msg})`;
        errors.push(stopped);
        break;
      } else {
        failedCount++; consecutiveErrors++; attempted++;
        const msg = data?.error?.message || `HTTP ${res.status}`;
        if (errors.length < 5) errors.push(msg);
        await record({ at: new Date().toISOString(), campaignId: params.campaignId, phone: digitsPhone, recipientName: r.fullName, status: "failed", errorDetail: msg });
      }
    } catch (err) {
      failedCount++; consecutiveErrors++; attempted++;
      const msg = err instanceof Error ? err.message : String(err);
      if (errors.length < 5) errors.push(msg);
      await record({ at: new Date().toISOString(), campaignId: params.campaignId, phone: digitsPhone, recipientName: r.fullName, status: "failed", errorDetail: msg });
    }

    // Abort early if Meta is rejecting everything (bad token/template). The
    // people after this point were never tried; `attempted` tells the caller.
    if (consecutiveErrors >= 5) {
      stopped = "Stopped after 5 failures in a row; the rest stay queued";
      errors.push(stopped);
      break;
    }

    await sleep(MSG_DELAY_MS);
    if ((i + 1) % BATCH_SIZE === 0) await sleep(BATCH_PAUSE_MS);
  }

  // Campaign sends land on each lead's LSQ timeline via the queue ONLY (the
  // cron paces the replays) — pushing inline here would hammer LSQ's rate
  // limits during a blast.
  await enqueueCrmSyncBatch(
    log.filter(l => l.status === "sent").map(l => ({
      kind: "wa" as const,
      payload: { phone: l.phone, direction: "outbound" as const, body: `Broadcast: template "${params.templateName}"`, via: "campaign" as const },
    })),
  ).catch(() => undefined);
  return {
    sentCount, failedCount, skippedCount, errors,
    skipReasons: [...skips.entries()].map(([why, n]) => `${n} ${why}`),
    attempted, ...(stopped ? { stopped } : {}),
  };
}

// The button parameters for a template's tracked link buttons ({SITE}/r/{{1}}:
// click tracking, or a "Personal chat" button). Meta requires one on every
// send. Outside a campaign the code belongs to no campaign; if it cannot be
// saved the send still goes, with "0", which opens the site.
async function trackedButtons(templateName: string, phone: string, campaignId: string | null): Promise<unknown[]> {
  const tracked = await getTrackedUrls(templateName).catch(() => []);
  if (!tracked.length) return [];
  const digits = (phone || "").replace(/\D/g, "");
  const codes = await mintLinks({ campaignId, phone: digits, tracked })
    .catch(() => tracked.map(t => ({ index: t.index, code: "0" })));
  return codes.map(c => ({ type: "button", sub_type: "url", index: String(c.index), parameters: [{ type: "text", text: c.code }] }));
}

// One-off test send to any number — renders exactly like a campaign send
// ({name} substitution, header image, click-tracking button params) but creates
// no campaign, contact, or send-log row. Tracked URL buttons get a real code
// that belongs to no campaign.
export async function sendTemplateTest(params: {
  phone: string;
  name?: string;
  templateName: string;
  languageCode: string;
  variables: string[];
  headerImageUrl?: string | null;
  channel?: ChannelCreds;
}): Promise<{ id?: string; error?: string }> {
  // Subscription gate. Returns as a normal send error so every existing
  // caller surfaces it the way it already surfaces a Meta failure.
  const blocked = await sendBlockedReason();
  if (blocked) return { error: blocked };
  const { token, phoneId } = getCreds(params.channel);
  if (!token || !phoneId) return { error: "WhatsApp credentials not configured" };
  // Details: the test number's own when it is a contact; otherwise a reminder
  // of what goes there, so the test still shows the message's shape.
  let own = params.variables;
  if (hasDetailTokens(own)) {
    const person = (await detailsByPhone([params.phone]).catch(() => new Map<string, DetailSource>())).get(last10(params.phone)) ?? null;
    own = fillDetails(own, person, k => `(their ${detailLabel(k).toLowerCase()})`).values;
  }
  // The broadcast screen fills a column of the uploaded file before a test.
  if (hasFileTokens(own)) return { error: "A blank uses a column of your file. Upload the list again in step 1, then send the test." };
  const vars = own.map(v => v.replace(/\{name\}/gi, firstName(params.name ?? "") || "there"));
  const components: unknown[] = [];
  if (params.headerImageUrl) components.push({ type: "header", parameters: [{ type: "image", image: { link: params.headerImageUrl } }] });
  // Resolved the same way as a real send — a test that renders differently from
  // the broadcast it is testing is worse than no test.
  const spec = await templateSpec(params.templateName, params.languageCode, params.channel);
  const bodyParams = bodyParameters(vars, spec.tokens);
  if (bodyParams.length) components.push({ type: "body", parameters: bodyParams });
  // A real code, not "0": a tester tapping the button should land where a
  // recipient will (for a Personal chat button, the chat it opens).
  components.push(...await trackedButtons(params.templateName, params.phone, null));
  try {
    const res = await extFetch(`${GRAPH}/${phoneId}/messages`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        messaging_product: "whatsapp",
        to: (params.phone || "").replace(/\D/g, ""),
        type: "template",
        template: { name: params.templateName, language: { code: params.languageCode }, ...(components.length ? { components } : {}) },
      }),
    });
    const data = await res.json().catch(() => ({}));
    if (res.ok && data?.messages?.[0]?.id) return { id: data.messages[0].id as string };
    return { error: data?.error?.message || `HTTP ${res.status}` };
  } catch (err) {
    return { error: err instanceof Error ? err.message : String(err) };
  }
}

// Sends a free-form text message. Only valid within the 24h customer-service
// window (i.e. in reply to a recent inbound message). Returns the Meta message id.
/**
 * Meta's code for "this number has no WhatsApp account".
 *
 * The message text for it varies ("Message Undeliverable", and longer
 * variants), so the CODE is the only stable way to tell a wrong number apart
 * from a rate limit or an expired token — all of which arrive as an ordinary
 * send failure otherwise.
 */
export const WA_NOT_ON_WHATSAPP = 131026;

/** The numeric error code Meta returned, if it returned one. */
export function metaErrorCode(data: unknown): number | undefined {
  const c = (data as { error?: { code?: unknown } } | null)?.error?.code;
  return typeof c === "number" ? c : undefined;
}

export async function sendText(phone: string, body: string, channel?: ChannelCreds): Promise<{ id?: string; error?: string; code?: number }> {
  // Subscription gate. Returns as a normal send error so every existing
  // caller surfaces it the way it already surfaces a Meta failure.
  const blocked = await sendBlockedReason();
  if (blocked) return { error: blocked };
  const { token, phoneId } = getCreds(channel);
  if (!token || !phoneId) return { error: "WhatsApp credentials not configured" };
  if (!body.trim()) return { error: "Empty message body" };
  try {
    const res = await extFetch(`${GRAPH}/${phoneId}/messages`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        messaging_product: "whatsapp",
        to: (phone || "").replace(/\D/g, ""),
        type: "text",
        text: { body: body.slice(0, 4096), preview_url: true },
      }),
    });
    const data = await res.json().catch(() => ({}));
    if (res.ok && data?.messages?.[0]?.id) return { id: data.messages[0].id as string };
    return { error: data?.error?.message || `HTTP ${res.status}`, code: metaErrorCode(data) };
  } catch (err) {
    return { error: err instanceof Error ? err.message : String(err) };
  }
}

// React to a specific inbound/outbound message with an emoji (tap-and-hold
// react, mirrored from the agent's side). Pass emoji: "" to remove a reaction.
// Not counted against the 24h window by Meta the same way free text is, but we
// only ever call this from an open conversation so it's a non-issue in practice.
export async function sendReaction(phone: string, messageId: string, emoji: string, channel?: ChannelCreds): Promise<{ id?: string; error?: string }> {
  // Subscription gate. Returns as a normal send error so every existing
  // caller surfaces it the way it already surfaces a Meta failure.
  const blocked = await sendBlockedReason();
  if (blocked) return { error: blocked };
  const { token, phoneId } = getCreds(channel);
  if (!token || !phoneId) return { error: "WhatsApp credentials not configured" };
  if (!messageId) return { error: "Missing target message id" };
  try {
    const res = await extFetch(`${GRAPH}/${phoneId}/messages`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        messaging_product: "whatsapp",
        to: (phone || "").replace(/\D/g, ""),
        type: "reaction",
        reaction: { message_id: messageId, emoji },
      }),
    });
    const data = await res.json().catch(() => ({}));
    if (res.ok && data?.messages?.[0]?.id) return { id: data.messages[0].id as string };
    return { error: data?.error?.message || `HTTP ${res.status}` };
  } catch (err) {
    return { error: err instanceof Error ? err.message : String(err) };
  }
}

// Sends a single product card from the WABA's connected catalog (Meta Commerce
// Manager). Free-form, 24h-window rules apply.
export async function sendProduct(phone: string, body: string, catalogId: string, productRetailerId: string, channel?: ChannelCreds): Promise<{ id?: string; error?: string }> {
  // Subscription gate. Returns as a normal send error so every existing
  // caller surfaces it the way it already surfaces a Meta failure.
  const blocked = await sendBlockedReason();
  if (blocked) return { error: blocked };
  return sendInteractive(phone, {
    type: "product",
    body: { text: body.slice(0, 1024) },
    action: { catalog_id: catalogId, product_retailer_id: productRetailerId },
  }, channel);
}

// Sends a multi-product list (≤30 products across ≤10 sections) from the catalog.
export async function sendProductList(phone: string, header: string, body: string, catalogId: string, sections: { title: string; productRetailerIds: string[] }[], channel?: ChannelCreds): Promise<{ id?: string; error?: string }> {
  // Subscription gate. Returns as a normal send error so every existing
  // caller surfaces it the way it already surfaces a Meta failure.
  const blocked = await sendBlockedReason();
  if (blocked) return { error: blocked };
  return sendInteractive(phone, {
    type: "product_list",
    header: { type: "text", text: header.slice(0, 60) },
    body: { text: body.slice(0, 1024) },
    action: {
      catalog_id: catalogId,
      sections: sections.slice(0, 10).map(s => ({ title: s.title.slice(0, 24), product_items: s.productRetailerIds.slice(0, 30).map(id => ({ product_retailer_id: id })) })),
    },
  }, channel);
}

// Shared sender for interactive payloads (product/product_list).
async function sendInteractive(phone: string, interactive: Record<string, unknown>, channel?: ChannelCreds): Promise<{ id?: string; error?: string }> {
  const { token, phoneId } = getCreds(channel);
  if (!token || !phoneId) return { error: "WhatsApp credentials not configured" };
  try {
    const res = await extFetch(`${GRAPH}/${phoneId}/messages`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ messaging_product: "whatsapp", to: (phone || "").replace(/\D/g, ""), type: "interactive", interactive }),
    });
    const data = await res.json().catch(() => ({}));
    if (res.ok && data?.messages?.[0]?.id) return { id: data.messages[0].id as string };
    return { error: data?.error?.message || `HTTP ${res.status}` };
  } catch (err) {
    return { error: err instanceof Error ? err.message : String(err) };
  }
}

// Sends one approved template to one recipient — the only message type allowed
// outside the 24h customer-service window. bodyParams fill the template's
// placeholders in order, positional ({{1}}..{{n}}) or NAMED
// ({{customer_name}}); headerImageUrl supplies the media for an IMAGE header.
export async function sendTemplateSingle(phone: string, templateName: string, languageCode: string, bodyParams: string[] = [], channel?: ChannelCreds, headerImageUrl?: string): Promise<{ id?: string; error?: string; code?: number }> {
  // Subscription gate. Returns as a normal send error so every existing
  // caller surfaces it the way it already surfaces a Meta failure.
  const blocked = await sendBlockedReason();
  if (blocked) return { error: blocked };
  const { token, phoneId } = getCreds(channel);
  if (!token || !phoneId) return { error: "WhatsApp credentials not configured" };
  const components: Record<string, unknown>[] = [];
  if (headerImageUrl?.trim()) components.push({ type: "header", parameters: [{ type: "image", image: { link: headerImageUrl.trim() } }] });
  // Only look up the parameter format when there is something to substitute —
  // most single sends (flow steps, notifications) pass no params at all and
  // must not pay for a Graph call.
  if (bodyParams.length) {
    const tokens = (await templateSpec(templateName, languageCode, channel).catch(() => ({ tokens: [] as string[] }))).tokens;
    const params = bodyParameters(bodyParams, tokens);
    if (params.length) components.push({ type: "body", parameters: params });
  }
  // A tracked link button needs its code here too, or Meta refuses the send.
  components.push(...(await trackedButtons(templateName, phone, null)) as Record<string, unknown>[]);
  try {
    const res = await extFetch(`${GRAPH}/${phoneId}/messages`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        messaging_product: "whatsapp",
        to: (phone || "").replace(/\D/g, ""),
        type: "template",
        template: { name: templateName, language: { code: languageCode }, ...(components.length ? { components } : {}) },
      }),
    });
    const data = await res.json().catch(() => ({}));
    if (res.ok && data?.messages?.[0]?.id) return { id: data.messages[0].id as string };
    return { error: data?.error?.message || `HTTP ${res.status}`, code: metaErrorCode(data) };
  } catch (err) {
    return { error: err instanceof Error ? err.message : String(err) };
  }
}

// Sends an approved CAROUSEL template: a bubble (the template body) above 2–10
// swipeable cards. Meta requires each card's media (image/video) at SEND time, so
// every card needs a public link. bubbleParams fill {{1}}.. in the bubble body;
// a card's optional bodyParams fill {{1}}.. in that card's body. Template-typed,
// so it's allowed outside the 24h window.
export async function sendCarouselTemplate(
  phone: string,
  templateName: string,
  languageCode: string,
  bubbleParams: string[],
  cards: { mediaUrl: string; kind?: "image" | "video"; bodyParams?: string[] }[],
  channel?: ChannelCreds,
): Promise<{ id?: string; error?: string }> {
  // Subscription gate. Returns as a normal send error so every existing
  // caller surfaces it the way it already surfaces a Meta failure.
  const blocked = await sendBlockedReason();
  if (blocked) return { error: blocked };
  const { token, phoneId } = getCreds(channel);
  if (!token || !phoneId) return { error: "WhatsApp credentials not configured" };
  const usable = cards.filter(c => c.mediaUrl?.trim());
  if (usable.length < 2) return { error: "A carousel template needs at least 2 cards with media" };
  const components: Record<string, unknown>[] = [];
  if (bubbleParams.length) components.push({ type: "body", parameters: bubbleParams.map(t => ({ type: "text", text: paramText(t) })) });
  components.push({
    type: "carousel",
    cards: usable.slice(0, 10).map((c, i) => {
      const kind = c.kind === "video" ? "video" : "image";
      const cardComps: Record<string, unknown>[] = [
        { type: "header", parameters: [{ type: kind, [kind]: { link: c.mediaUrl.trim() } }] },
      ];
      if (c.bodyParams?.length) cardComps.push({ type: "body", parameters: c.bodyParams.map(t => ({ type: "text", text: paramText(t) })) });
      return { card_index: i, components: cardComps };
    }),
  });
  try {
    const res = await extFetch(`${GRAPH}/${phoneId}/messages`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        messaging_product: "whatsapp",
        to: (phone || "").replace(/\D/g, ""),
        type: "template",
        template: { name: templateName, language: { code: languageCode }, components },
      }),
    });
    const data = await res.json().catch(() => ({}));
    if (res.ok && data?.messages?.[0]?.id) return { id: data.messages[0].id as string };
    return { error: data?.error?.message || `HTTP ${res.status}` };
  } catch (err) {
    return { error: err instanceof Error ? err.message : String(err) };
  }
}

// Sends a media message (image/video/document/audio) by public URL. Free-form,
// so 24h-window rules apply just like sendText.
export async function sendMedia(phone: string, kind: "image" | "video" | "document" | "audio", url: string, caption?: string, channel?: ChannelCreds): Promise<{ id?: string; error?: string }> {
  // Subscription gate. Returns as a normal send error so every existing
  // caller surfaces it the way it already surfaces a Meta failure.
  const blocked = await sendBlockedReason();
  if (blocked) return { error: blocked };
  const { token, phoneId } = getCreds(channel);
  if (!token || !phoneId) return { error: "WhatsApp credentials not configured" };
  const media: Record<string, unknown> = { link: url };
  if (caption && (kind === "image" || kind === "video" || kind === "document")) media.caption = caption;
  try {
    const res = await extFetch(`${GRAPH}/${phoneId}/messages`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ messaging_product: "whatsapp", to: (phone || "").replace(/\D/g, ""), type: kind, [kind]: media }),
    });
    const data = await res.json().catch(() => ({}));
    if (res.ok && data?.messages?.[0]?.id) return { id: data.messages[0].id as string };
    return { error: data?.error?.message || `HTTP ${res.status}` };
  } catch (err) {
    return { error: err instanceof Error ? err.message : String(err) };
  }
}

// Sends a message with a tappable URL button (interactive cta_url). Free-form,
// 24h-window rules apply — used when an AI answer references a link.
export async function sendCtaUrl(phone: string, body: string, buttonText: string, url: string, channel?: ChannelCreds, headerImageUrl?: string): Promise<{ id?: string; error?: string }> {
  // Subscription gate. Returns as a normal send error so every existing
  // caller surfaces it the way it already surfaces a Meta failure.
  const blocked = await sendBlockedReason();
  if (blocked) return { error: blocked };
  return sendInteractive(phone, {
    type: "cta_url",
    ...(headerImageUrl ? { header: { type: "image", image: { link: headerImageUrl } } } : {}),
    body: { text: body.slice(0, 1024) },
    action: { name: "cta_url", parameters: { display_text: buttonText.slice(0, 20) || "View details", url } },
  }, channel);
}

// Sends an interactive quick-reply button message (max 3 buttons, titles ≤20 chars).
// Free-form → 24h-window rules apply.
export async function sendButtons(phone: string, body: string, buttons: { id: string; title: string }[], channel?: ChannelCreds): Promise<{ id?: string; error?: string }> {
  // Subscription gate. Returns as a normal send error so every existing
  // caller surfaces it the way it already surfaces a Meta failure.
  const blocked = await sendBlockedReason();
  if (blocked) return { error: blocked };
  const { token, phoneId } = getCreds(channel);
  if (!token || !phoneId) return { error: "WhatsApp credentials not configured" };
  const btns = buttons.filter(b => b.title.trim()).slice(0, 3);
  if (!body.trim() || btns.length === 0) return { error: "Body and at least one button required" };
  try {
    const res = await extFetch(`${GRAPH}/${phoneId}/messages`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        messaging_product: "whatsapp",
        to: (phone || "").replace(/\D/g, ""),
        type: "interactive",
        interactive: {
          type: "button",
          body: { text: body.slice(0, 1024) },
          action: { buttons: btns.map(b => ({ type: "reply", reply: { id: b.id.slice(0, 256), title: b.title.slice(0, 20) } })) },
        },
      }),
    });
    const data = await res.json().catch(() => ({}));
    if (res.ok && data?.messages?.[0]?.id) return { id: data.messages[0].id as string };
    return { error: data?.error?.message || `HTTP ${res.status}` };
  } catch (err) {
    return { error: err instanceof Error ? err.message : String(err) };
  }
}

// Sends an interactive list message (≤10 rows across all sections).
export async function sendList(phone: string, body: string, buttonText: string, sections: { title: string; rows: { id: string; title: string; description?: string }[] }[], channel?: ChannelCreds): Promise<{ id?: string; error?: string }> {
  // Subscription gate. Returns as a normal send error so every existing
  // caller surfaces it the way it already surfaces a Meta failure.
  const blocked = await sendBlockedReason();
  if (blocked) return { error: blocked };
  const { token, phoneId } = getCreds(channel);
  if (!token || !phoneId) return { error: "WhatsApp credentials not configured" };
  try {
    const res = await extFetch(`${GRAPH}/${phoneId}/messages`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        messaging_product: "whatsapp",
        to: (phone || "").replace(/\D/g, ""),
        type: "interactive",
        interactive: {
          type: "list",
          body: { text: body.slice(0, 1024) },
          action: {
            button: buttonText.slice(0, 20),
            sections: sections.map(s => ({
              title: s.title.slice(0, 24),
              rows: s.rows.map(r => ({ id: r.id.slice(0, 200), title: r.title.slice(0, 24), ...(r.description ? { description: r.description.slice(0, 72) } : {}) })),
            })),
          },
        },
      }),
    });
    const data = await res.json().catch(() => ({}));
    if (res.ok && data?.messages?.[0]?.id) return { id: data.messages[0].id as string };
    return { error: data?.error?.message || `HTTP ${res.status}` };
  } catch (err) {
    return { error: err instanceof Error ? err.message : String(err) };
  }
}

// ── Template management ───────────────────────────────────────────────────────

// Sample media for template submissions must go through Meta's *resumable
// upload* API (scoped to the App, not the WABA) — the returned `h:…` handle is
// what message_templates accepts as the header example. A plain URL won't do.
export async function uploadSampleMedia(file: { bytes: ArrayBuffer; mime: string }, channel?: ChannelCreds): Promise<{ handle?: string; error?: string }> {
  const { token, appId } = getCreds(channel);
  if (!token) return { error: "Missing META_WA_ACCESS_TOKEN" };
  if (!appId) return { error: "Missing META_WA_APP_ID — the Meta App ID is required to upload template sample media" };
  try {
    const start = await extFetch(`${GRAPH}/${appId}/uploads?file_length=${file.bytes.byteLength}&file_type=${encodeURIComponent(file.mime)}`, {
      method: "POST",
      headers: { Authorization: `OAuth ${token}` },
    });
    const session = await start.json().catch(() => ({}));
    if (!start.ok || !session?.id) return { error: session?.error?.message || `Upload session failed (HTTP ${start.status})` };
    // The one call that puts real bytes on the wire. Slow here is normal, not
    // broken, so it gets the long deadline rather than the default.
    const up = await extFetch(`${GRAPH}/${session.id}`, {
      method: "POST",
      headers: { Authorization: `OAuth ${token}`, file_offset: "0" },
      body: file.bytes,
    }, TIMEOUT.upload);
    const data = await up.json().catch(() => ({}));
    if (!up.ok || !data?.h) return { error: data?.error?.message || `Upload failed (HTTP ${up.status})` };
    return { handle: data.h as string };
  } catch (err) {
    return { error: err instanceof Error ? err.message : String(err) };
  }
}

// ── Business profile (the connected number's own public profile) ──────────────
// Unlike end-user profile photos (which Meta doesn't expose), the BUSINESS's own
// profile on the connected number is editable via the Cloud API.
export interface BusinessProfile {
  about?: string;
  address?: string;
  description?: string;
  email?: string;
  vertical?: string;          // industry, e.g. "PROF_SERVICES"
  websites?: string[];
  profilePictureUrl?: string; // read-only (set via setProfilePicture)
}

const WA_VERTICALS = ["UNDEFINED","OTHER","AUTO","BEAUTY","APPAREL","EDU","ENTERTAIN","EVENT_PLAN","FINANCE","GROCERY","GOVT","HOTEL","HEALTH","NONPROFIT","PROF_SERVICES","RETAIL","TRAVEL","RESTAURANT","NOT_A_BIZ"] as const;
export const WA_PROFILE_VERTICALS: readonly string[] = WA_VERTICALS;

export async function getBusinessProfile(channel?: ChannelCreds): Promise<{ profile?: BusinessProfile; error?: string }> {
  const { token, phoneId } = getCreds(channel);
  if (!token || !phoneId) return { error: "WhatsApp credentials not configured" };
  try {
    const fields = "about,address,description,email,profile_picture_url,websites,vertical";
    const r = await extFetch(`${GRAPH}/${phoneId}/whatsapp_business_profile?fields=${fields}`, {
      headers: { Authorization: `Bearer ${token}` }, cache: "no-store",
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) return { error: j?.error?.message || `Fetch failed (HTTP ${r.status})` };
    const p = (j.data?.[0] ?? {}) as Record<string, unknown>;
    return { profile: {
      about: (p.about as string) ?? "",
      address: (p.address as string) ?? "",
      description: (p.description as string) ?? "",
      email: (p.email as string) ?? "",
      vertical: (p.vertical as string) ?? "",
      websites: (p.websites as string[]) ?? [],
      profilePictureUrl: (p.profile_picture_url as string) ?? "",
    } };
  } catch (err) {
    return { error: err instanceof Error ? err.message : String(err) };
  }
}

// Update the editable text fields. Pass only the fields you want to change.
export async function updateBusinessProfile(fields: BusinessProfile, channel?: ChannelCreds): Promise<{ success: boolean; error?: string }> {
  const { token, phoneId } = getCreds(channel);
  if (!token || !phoneId) return { success: false, error: "WhatsApp credentials not configured" };
  // Only send fields that actually have a value — Meta rejects empty strings
  // (e.g. an empty `email`) with a generic (#131000) error rather than treating
  // them as "leave unchanged".
  const body: Record<string, unknown> = { messaging_product: "whatsapp" };
  const v = (s?: string) => (typeof s === "string" && s.trim() ? s.trim() : undefined);
  if (v(fields.about)) body.about = v(fields.about)!.slice(0, 139);
  if (v(fields.address)) body.address = v(fields.address)!.slice(0, 256);
  if (v(fields.description)) body.description = v(fields.description)!.slice(0, 512);
  if (v(fields.email)) body.email = v(fields.email)!.slice(0, 128);
  if (v(fields.vertical)) body.vertical = fields.vertical;
  const sites = (fields.websites ?? []).map(w => w.trim()).filter(Boolean).slice(0, 2);
  if (sites.length) body.websites = sites;
  if (Object.keys(body).length === 1) return { success: true };   // nothing to update
  try {
    const r = await extFetch(`${GRAPH}/${phoneId}/whatsapp_business_profile`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    const j = await r.json().catch(() => ({}));
    const e = j?.error;
    if (!r.ok || e) {
      const detail = e?.error_user_msg || e?.error_data?.details || e?.message || `Update failed (HTTP ${r.status})`;
      return { success: false, error: detail };
    }
    return { success: true };
  } catch (err) {
    return { success: false, error: err instanceof Error ? err.message : String(err) };
  }
}

// Set the profile photo: resumable-upload the bytes → handle → set it on the
// profile. Meta wants a square image (≥192px, ≤640px recommended), JPEG/PNG.
export async function setProfilePicture(file: { bytes: ArrayBuffer; mime: string }, channel?: ChannelCreds): Promise<{ success: boolean; error?: string }> {
  const up = await uploadSampleMedia(file, channel);   // returns Meta upload handle
  if (!up.handle) return { success: false, error: up.error || "Photo upload failed" };
  const { token, phoneId } = getCreds(channel);
  try {
    const r = await extFetch(`${GRAPH}/${phoneId}/whatsapp_business_profile`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ messaging_product: "whatsapp", profile_picture_handle: up.handle }),
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok || j?.error) return { success: false, error: j?.error?.message || `Set photo failed (HTTP ${r.status})` };
    return { success: true };
  } catch (err) {
    return { success: false, error: err instanceof Error ? err.message : String(err) };
  }
}

export type TemplateButton =
  | { type: "QUICK_REPLY"; text: string }
  | { type: "URL"; text: string; url: string; example?: string }   // example required when url has a {{1}} suffix
  | { type: "PHONE_NUMBER"; text: string; phoneNumber: string }
  | { type: "COPY_CODE"; example: string };

export interface CarouselCardInput {
  headerFormat: "IMAGE" | "VIDEO";
  headerHandle: string;         // from uploadSampleMedia
  bodyText: string;
  buttons: TemplateButton[];    // Meta requires 1–2 per card, same set on every card
}

export type HeaderType = "NONE" | "TEXT" | "IMAGE" | "VIDEO" | "DOCUMENT";

export interface CreateTemplateInput {
  name: string;                 // lowercase letters, digits, underscores
  language: string;             // e.g. en_US
  category: "MARKETING" | "UTILITY" | "AUTHENTICATION";
  headerType?: HeaderType;
  headerText?: string;          // TEXT header — may contain one {{1}}
  headerExample?: string;       // sample value when headerText has {{1}}
  headerHandle?: string;        // IMAGE/VIDEO/DOCUMENT header — from uploadSampleMedia
  bodyText: string;             // may contain {{1}}, {{2}}, …
  footerText?: string;
  exampleValues?: string[];     // required by Meta when bodyText has variables
  buttons?: TemplateButton[];   // up to 10; max 2 URL, 1 phone
  carouselCards?: CarouselCardInput[]; // 2–10 cards → CAROUSEL template
}

function buttonPayload(b: TemplateButton): Record<string, unknown> {
  switch (b.type) {
    case "QUICK_REPLY": return { type: "QUICK_REPLY", text: b.text.slice(0, 25) };
    case "URL": return {
      type: "URL", text: b.text.slice(0, 25), url: b.url,
      ...(/\{\{1\}\}/.test(b.url) && b.example ? { example: [b.example] } : {}),
    };
    case "PHONE_NUMBER": return { type: "PHONE_NUMBER", text: b.text.slice(0, 25), phone_number: b.phoneNumber };
    case "COPY_CODE": return { type: "COPY_CODE", example: b.example.slice(0, 15) };
  }
}

// The body component with Meta's sample values. NAMED templates pair each
// sample with its name; POSITIONAL ones send them in order.
function bodyComponent(bodyText: string, exampleValues: string[] | undefined): Record<string, unknown> {
  const tokens = templatePlaceholders(bodyText);
  if (!tokens.length || !exampleValues?.length) return { type: "BODY", text: bodyText };
  if (isNamedFormat(tokens)) {
    return { type: "BODY", text: bodyText, example: { body_text_named_params: tokens.map((t, i) => ({ param_name: t, example: exampleValues[i] ?? "" })) } };
  }
  return { type: "BODY", text: bodyText, example: { body_text: [exampleValues] } };
}

// Assembles the components array exactly as Meta's message_templates endpoint
// expects: HEADER → BODY → FOOTER → BUTTONS, or BODY + CAROUSEL for carousels.
function buildTemplateComponents(input: CreateTemplateInput): { components?: Record<string, unknown>[]; error?: string } {
  const components: Record<string, unknown>[] = [];
  const varError = bodyVariableError(input.bodyText);
  if (varError) return { error: varError };

  if (input.carouselCards?.length) {
    if (input.carouselCards.length < 2 || input.carouselCards.length > 10) return { error: "Carousel needs 2–10 cards" };
    components.push(bodyComponent(input.bodyText, input.exampleValues));
    const cards = [];
    for (const card of input.carouselCards) {
      if (!card.headerHandle) return { error: "Every carousel card needs an uploaded image/video" };
      if (!card.bodyText.trim()) return { error: "Every carousel card needs body text" };
      if (!card.buttons.length || card.buttons.length > 2) return { error: "Every carousel card needs 1–2 buttons" };
      cards.push({
        components: [
          { type: "HEADER", format: card.headerFormat, example: { header_handle: [card.headerHandle] } },
          { type: "BODY", text: card.bodyText.slice(0, 160) },
          { type: "BUTTONS", buttons: card.buttons.map(buttonPayload) },
        ],
      });
    }
    components.push({ type: "CAROUSEL", cards });
    return { components };
  }

  const headerType = input.headerType ?? "NONE";
  if (headerType === "TEXT") {
    if (!input.headerText?.trim()) return { error: "Header text is required for a text header" };
    const headerHasVar = /\{\{1\}\}/.test(input.headerText);
    components.push({
      type: "HEADER", format: "TEXT", text: input.headerText.trim().slice(0, 60),
      ...(headerHasVar ? { example: { header_text: [input.headerExample || "example"] } } : {}),
    });
  } else if (headerType === "IMAGE" || headerType === "VIDEO" || headerType === "DOCUMENT") {
    if (!input.headerHandle) return { error: `Upload a sample ${headerType.toLowerCase()} for the header first` };
    components.push({ type: "HEADER", format: headerType, example: { header_handle: [input.headerHandle] } });
  }

  components.push(bodyComponent(input.bodyText, input.exampleValues));
  if (input.footerText?.trim()) components.push({ type: "FOOTER", text: input.footerText.trim().slice(0, 60) });

  if (input.buttons?.length) {
    if (input.buttons.length > 10) return { error: "At most 10 buttons" };
    if (input.buttons.filter(b => b.type === "URL").length > 2) return { error: "At most 2 URL buttons" };
    if (input.buttons.filter(b => b.type === "PHONE_NUMBER").length > 1) return { error: "At most 1 phone button" };
    components.push({ type: "BUTTONS", buttons: input.buttons.map(buttonPayload) });
  }
  return { components };
}

// Submits a new template to Meta for approval. Status starts as PENDING.
export async function createTemplate(input: CreateTemplateInput, channel?: ChannelCreds): Promise<{ id?: string; status?: string; error?: string }> {
  const { token, wabaId } = wabaCreds(channel);
  if (!token || !wabaId) return { error: "Missing META_WA_ACCESS_TOKEN / META_WA_WABA_ID" };
  if (!/^[a-z0-9_]{1,512}$/.test(input.name)) return { error: "Template name must be lowercase letters, digits, underscores" };
  const built = buildTemplateComponents(input);
  if (built.error || !built.components) return { error: built.error ?? "Invalid template" };
  const components = built.components;
  try {
    const res = await extFetch(`${GRAPH}/${wabaId}/message_templates`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        name: input.name, language: input.language, category: input.category, components,
        ...(isNamedFormat(templatePlaceholders(input.bodyText)) ? { parameter_format: "NAMED" } : {}),
      }),
    });
    const data = await res.json().catch(() => ({}));
    if (res.ok) return { id: data.id as string, status: (data.status as string) ?? "PENDING" };
    return { error: data?.error?.error_user_msg || data?.error?.message || `HTTP ${res.status}` };
  } catch (err) {
    return { error: err instanceof Error ? err.message : String(err) };
  }
}

/** Meta lets a template be edited only in these states. */
export const EDITABLE_TEMPLATE_STATUSES = ["APPROVED", "REJECTED", "PAUSED"];

/**
 * Edits an existing template in place: POST /{template-id}. Meta replaces
 * EVERY component with the ones sent, so the whole template goes, not a diff.
 * Name and language can never change; category only while it is not APPROVED.
 * An approved template can be edited once a day and 10 times in 30 days, and
 * each edit goes back through Meta's review.
 */
export async function editTemplate(
  templateId: string,
  input: CreateTemplateInput,
  opts: { category?: string },
  channel?: ChannelCreds,
): Promise<{ success: boolean; error?: string }> {
  const { token } = wabaCreds(channel);
  if (!token) return { success: false, error: "Missing META_WA_ACCESS_TOKEN" };
  if (!/^\d+$/.test(templateId)) return { success: false, error: "Invalid template id" };
  const built = buildTemplateComponents(input);
  if (built.error || !built.components) return { success: false, error: built.error ?? "Invalid template" };
  try {
    const res = await extFetch(`${GRAPH}/${templateId}`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ components: built.components, ...(opts.category ? { category: opts.category } : {}) }),
    });
    const data = await res.json().catch(() => ({}));
    if (res.ok && data?.success !== false) return { success: true };
    return { success: false, error: data?.error?.error_user_msg || data?.error?.message || `HTTP ${res.status}` };
  } catch (err) {
    return { success: false, error: err instanceof Error ? err.message : String(err) };
  }
}

// Deletes a template by name (removes all language versions of that name).
export async function deleteTemplate(name: string, channel?: ChannelCreds): Promise<{ success: boolean; error?: string }> {
  const { token, wabaId } = wabaCreds(channel);
  if (!token || !wabaId) return { success: false, error: "Missing META_WA_ACCESS_TOKEN / META_WA_WABA_ID" };
  try {
    const res = await extFetch(`${GRAPH}/${wabaId}/message_templates?name=${encodeURIComponent(name)}`, {
      method: "DELETE",
      headers: { Authorization: `Bearer ${token}` },
    });
    const data = await res.json().catch(() => ({}));
    if (res.ok && data?.success !== false) return { success: true };
    return { success: false, error: data?.error?.message || `HTTP ${res.status}` };
  } catch (err) {
    return { success: false, error: err instanceof Error ? err.message : String(err) };
  }
}

// Creates a Meta AUTHENTICATION-category template (OTP). Meta supplies the body
// copy itself ("{{1}} is your verification code" + security note) — only the
// code-delivery button and expiry are specified. Usually auto-approved fast.
export async function createAuthTemplate(name: string, language: string, channel?: ChannelCreds): Promise<{ id?: string; status?: string; error?: string }> {
  const { token, wabaId } = wabaCreds(channel);
  if (!token || !wabaId) return { error: "Missing META_WA_ACCESS_TOKEN / META_WA_WABA_ID" };
  if (!/^[a-z0-9_]{1,512}$/.test(name)) return { error: "Template name must be lowercase letters, digits, underscores" };
  try {
    const res = await extFetch(`${GRAPH}/${wabaId}/message_templates`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        name, language, category: "AUTHENTICATION",
        components: [
          { type: "BODY", add_security_recommendation: true },
          { type: "FOOTER", code_expiration_minutes: 10 },
          { type: "BUTTONS", buttons: [{ type: "OTP", otp_type: "COPY_CODE" }] },
        ],
      }),
    });
    const data = await res.json().catch(() => ({}));
    if (res.ok) return { id: data.id as string, status: (data.status as string) ?? "PENDING" };
    return { error: data?.error?.error_user_msg || data?.error?.message || `HTTP ${res.status}` };
  } catch (err) {
    return { error: err instanceof Error ? err.message : String(err) };
  }
}

// Sends an AUTHENTICATION template: the code fills both the body {{1}} and the
// copy-code button (Meta requires the button parameter, sub_type "url").
export async function sendAuthTemplate(phone: string, templateName: string, languageCode: string, code: string, channel?: ChannelCreds): Promise<{ id?: string; error?: string }> {
  // Subscription gate. Returns as a normal send error so every existing
  // caller surfaces it the way it already surfaces a Meta failure.
  const blocked = await sendBlockedReason();
  if (blocked) return { error: blocked };
  const { token, phoneId } = getCreds(channel);
  if (!token || !phoneId) return { error: "WhatsApp credentials not configured" };
  try {
    const res = await extFetch(`${GRAPH}/${phoneId}/messages`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        messaging_product: "whatsapp",
        to: (phone || "").replace(/\D/g, ""),
        type: "template",
        template: {
          name: templateName,
          language: { code: languageCode },
          components: [
            { type: "body", parameters: [{ type: "text", text: code }] },
            { type: "button", sub_type: "url", index: "0", parameters: [{ type: "text", text: code }] },
          ],
        },
      }),
    });
    const data = await res.json().catch(() => ({}));
    if (res.ok && data?.messages?.[0]?.id) return { id: data.messages[0].id as string };
    return { error: data?.error?.message || `HTTP ${res.status}` };
  } catch (err) {
    return { error: err instanceof Error ? err.message : String(err) };
  }
}

export interface WaTemplate {
  id?: string;
  name: string;
  status: string;               // APPROVED | PENDING | REJECTED | PAUSED | DISABLED | IN_APPEAL
  language: string;
  category: string;
  rejected_reason?: string | null;
  components: { type: string; format?: string; text?: string; buttons?: { type: string; text?: string }[]; cards?: unknown[] }[];
}

export async function fetchTemplates(channel?: ChannelCreds): Promise<WaTemplate[]> {
  const { token, wabaId } = wabaCreds(channel);
  if (!token || !wabaId) throw new Error("Missing META_WA_ACCESS_TOKEN / META_WA_WABA_ID");
  const res = await extFetch(`${GRAPH}/${wabaId}/message_templates?fields=id,name,status,language,category,components,rejected_reason&limit=200`, {
    headers: { Authorization: `Bearer ${token}` },
    cache: "no-store",
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data?.error?.message || `HTTP ${res.status}`);
  return (data.data ?? []) as WaTemplate[];
}

// ── Rendering a sent template back into its real text ──────────────────────────
//
// A template send stores only the template NAME in the conversation, so Live
// Chat showed `template "rnr_03_about_us"` where the message body should be —
// the one part of the message the lead never sees was also the only part the
// counsellor saw. This renders the BODY with the step's params filled, exactly
// as the composer's own preview does, so the thread shows what was actually
// delivered.
//
// Why memoised: the alternative is one fetchTemplates() per send, and a drip
// drain or a batch of nudges would fan that into dozens of Graph calls against
// the same WABA in one tick — straight into the per-WABA rate limit (#80008).
// A short TTL keyed by WABA collapses a whole drain to one network read, and a
// template's copy does not change minute to minute. A miss or a failure costs
// nothing: the caller keeps its existing label.
const TEMPLATE_CACHE_TTL_MS = 5 * 60_000;
const templateListCache = new Map<string, { at: number; list: WaTemplate[] }>();

async function cachedTemplates(channel?: ChannelCreds): Promise<WaTemplate[]> {
  const { wabaId } = wabaCreds(channel);
  const key = wabaId ?? "env";
  const hit = templateListCache.get(key);
  if (hit && Date.now() - hit.at < TEMPLATE_CACHE_TTL_MS) return hit.list;
  const list = await fetchTemplates(channel);
  templateListCache.set(key, { at: Date.now(), list });
  return list;
}

export type TemplateHeader = "NONE" | "TEXT" | "IMAGE" | "VIDEO" | "DOCUMENT" | "LOCATION";

/**
 * What kind of header a template has, from the 5-minute template cache. null
 * when the template cannot be found or the list cannot be read: the caller then
 * keeps its old behaviour rather than guessing.
 *
 * Exists so an image is only ever attached to an IMAGE header. Meta refuses the
 * whole message when a header parameter does not match the template (an image
 * on a TEXT header, or no image on an IMAGE header).
 */
export async function templateHeaderFormat(name: string, language: string | null | undefined, channel?: ChannelCreds): Promise<TemplateHeader | null> {
  try {
    const list = await cachedTemplates(channel);
    const t = list.find(x => x.name === name && (!language || x.language === language)) ?? list.find(x => x.name === name);
    if (!t) return null;
    const h = (t.components ?? []).find(c => c.type === "HEADER");
    return h ? (String(h.format ?? "TEXT").toUpperCase() as TemplateHeader) : "NONE";
  } catch {
    return null;
  }
}

/** A template's quick-reply button labels, from the 5-minute cache. [] when unknown. */
export async function templateQuickReplies(name: string, channel?: ChannelCreds): Promise<string[]> {
  try {
    const t = (await cachedTemplates(channel)).find(x => x.name === name);
    const buttons = (t?.components ?? []).find(c => c.type === "BUTTONS")?.buttons ?? [];
    return buttons.filter(b => b.type === "QUICK_REPLY" && b.text).map(b => String(b.text));
  } catch { return []; }
}

/** Every approved template with an IMAGE header, across the given numbers' accounts, one row per name. */
export async function imageHeaderTemplates(channels: (ChannelCreds | undefined)[]): Promise<{ name: string; language: string; category: string }[]> {
  const seen = new Map<string, { name: string; language: string; category: string }>();
  for (const ch of channels) {
    const list = await cachedTemplates(ch).catch(() => [] as WaTemplate[]);
    for (const t of list) {
      if (t.status !== "APPROVED") continue;
      const h = (t.components ?? []).find(c => c.type === "HEADER");
      if (String(h?.format ?? "").toUpperCase() !== "IMAGE") continue;
      if (!seen.has(t.name)) seen.set(t.name, { name: t.name, language: t.language, category: t.category });
    }
  }
  return [...seen.values()].sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * The BODY of a sent template, with `params` substituted into {{n}} — or null
 * when the template cannot be found or read. Params must already be resolved
 * (tokens filled); this does no token resolution of its own.
 *
 * Never throws: a logging helper that threw would turn a delivered message into
 * a failed step. On any error the caller falls back to its own label.
 */
export async function renderTemplateBody(
  templateName: string,
  languageCode: string | undefined,
  params: readonly string[],
  channel?: ChannelCreds,
): Promise<string | null> {
  try {
    const list = await cachedTemplates(channel);
    const found = list.find(t => t.name === templateName && (!languageCode || t.language === languageCode))
      ?? list.find(t => t.name === templateName);
    const body = (found?.components ?? []).find(c => c.type === "BODY") as { text?: string } | undefined;
    if (!body?.text) return null;
    const rendered = fillBody(body.text, params, []).trim();
    return rendered || null;
  } catch {
    return null;
  }
}

// ── Pre-flight: can this number actually send this template? ───────────────────
//
// Templates are scoped to a WhatsApp Business Account, not to the app. This
// account has three numbers across two WABAs with 6, 80 and 88 templates
// respectively, so a name that is perfectly valid on one number does not exist
// on another. Picking the template first and changing the number afterwards
// leaves a selection the target WABA has never heard of.
//
// The failure mode is what makes this worth a network call. Meta rejects those
// sends with (#132001) "Template name does not exist in the translation" — but
// per message, during the queue drain, minutes after the composer has already
// said "Sent to 1,224 recipients." Nothing is delivered and nothing on screen
// says so.
export interface TemplateCheck {
  ok: boolean;
  /** One sentence naming the problem and what to do — safe to show a sender. */
  reason?: string;
}

export async function checkTemplateSendable(
  name: string,
  language: string,
  channel?: ChannelCreds,
): Promise<TemplateCheck> {
  const wanted = name.trim();
  const lang = language.trim() || "en_US";
  if (!wanted) return { ok: false, reason: "No template name given." };

  const all = await fetchTemplates(channel);            // throws — caller decides
  const sameName = all.filter(t => t.name === wanted);

  if (sameName.length === 0) {
    // The common case: right template, wrong number.
    const near = all.filter(t => t.status === "APPROVED").slice(0, 3).map(t => t.name);
    return {
      ok: false,
      reason: `The template "${wanted}" doesn't exist on this number's WhatsApp Business Account, so Meta would reject every message (#132001). Templates belong to one account — pick a template from this number's list, or switch back to the number you chose it on.`
        + (near.length ? ` Approved here: ${near.join(", ")}${all.length > near.length ? ", …" : ""}.` : ""),
    };
  }

  const exact = sameName.find(t => t.language === lang);
  if (!exact) {
    const langs = sameName.map(t => t.language).join(", ");
    return {
      ok: false,
      reason: `"${wanted}" exists on this number but not in ${lang}. Available languages: ${langs}.`,
    };
  }

  if (exact.status !== "APPROVED") {
    // PENDING / REJECTED / PAUSED / DISABLED all fail to send, each for its own
    // reason, so say which one rather than a generic "not approved".
    const why = exact.rejected_reason ? ` (${exact.rejected_reason})` : "";
    return {
      ok: false,
      reason: `"${wanted}" is ${exact.status} on this number, not APPROVED${why}, so Meta won't deliver it. Wait for approval or pick an approved template.`,
    };
  }

  return { ok: true };
}

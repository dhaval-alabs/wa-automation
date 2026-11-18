// Meta conversions: tell Meta what happened to a lead AFTER the ad click, so its
// delivery can learn which clicks become real customers and find more of them.
//
// One connector, two of Meta's routes, chosen per lead by which identifier we
// hold for them:
//
//   • ctwa_clid  — the lead started a chat from a Click-to-WhatsApp ad. Meta's
//     "Conversions API for Business Messaging": events go to the business's
//     dataset with action_source "business_messaging". The event name MUST be
//     one of Meta's fixed list (QualifiedLead, Purchase, LeadSubmitted …).
//   • lead_id    — the lead came from a Facebook / Instagram Instant Form. Meta's
//     "Conversions API for CRM" (Conversion Leads): the stage label is the event
//     name, action_source "system_generated", custom_data.event_source "crm".
//   • fbclid     — the lead clicked a Meta ad to a website and then reached us.
//     Same CRM route; with no lead_id Meta's guide says to send hashed email
//     and/or phone plus fbc ("fb.1.<first seen ms>.<fbclid>", not hashed).
//
// Neither route can be used without that identifier, so a lead that did not come
// from a Meta ad is skipped (not an error: most leads are not).
//
// Facts relied on (developers.facebook.com, read 2026-11-18):
//   - POST /{dataset_id}/events; body { data: [...], partner_agent }.
//   - WhatsApp user_data: whatsapp_business_account_id + ctwa_clid, NOT hashed.
//   - CRM user_data: lead_id (15-17 digits); at least one stage after the raw lead
//     event; event_time after the lead was created and within 7 days of upload.
//   - Meta does not de-duplicate for us: each (lead, event) is sent once, which
//     the delivery layer enforces with the event's dedupeKey.
// Not verified against live traffic: that is what Events Manager's dataset view
// is for, and the panel's event log keeps Meta's answer for every send.

import { createHash } from "node:crypto";
import { DeliveryError, failed, unreachable, type OutboundEvent, type OutboundProvider } from "../delivery";

const GRAPH = () => `https://graph.facebook.com/${process.env.META_GRAPH_VERSION || "v22.0"}`;

/** The event names Meta accepts for a Click-to-WhatsApp conversion (Business Messaging guide). */
export const META_WA_EVENT_NAMES = [
  "Purchase", "LeadSubmitted", "QualifiedLead", "InitiateCheckout", "AddToCart", "ViewContent",
  "OrderCreated", "OrderShipped", "OrderDelivered", "OrderCanceled", "OrderReturned",
  "CartAbandoned", "RatingProvided", "ReviewProvided",
] as const;
const WA_NAMES = new Map<string, string>(META_WA_EVENT_NAMES.map(n => [n.toLowerCase(), n]));

/** The stage label for "a lead has just arrived", usable on the left of the stage map. */
export const NEW_LEAD = "new lead";

/**
 * "Qualified = QualifiedLead, Enrolled = Purchase" → stage (lowercase) → event
 * name. Separators: comma, semicolon or new line. A line with no "=" is ignored.
 */
export function parseStageMap(text: string | undefined): Map<string, string> {
  const out = new Map<string, string>();
  for (const part of (text ?? "").split(/[,;\n]/)) {
    const i = part.indexOf("=");
    if (i < 1) continue;
    const stage = part.slice(0, i).trim().toLowerCase();
    const name = part.slice(i + 1).trim();
    if (stage && name) out.set(stage, name.slice(0, 80));
  }
  return out;
}

/** Meta's spelling of a Click-to-WhatsApp event name, or null when it is not one of them. */
export function waEventName(name: string): string | null {
  return WA_NAMES.get(name.trim().toLowerCase()) ?? null;
}

export type Route = "whatsapp" | "crm" | "web";

/** Which of Meta's routes this lead can use, from the identifiers on file. */
export function routeFor(ids: OutboundEvent["ids"]): Route | null {
  if (ids?.ctwaClid) return "whatsapp";
  if (ids?.metaLeadId) return "crm";
  if (ids?.fbclid) return "web";
  return null;
}

const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");

/** Meta's normalisation before hashing: email trimmed and lowercased; phone digits with country code, no leading zeros. */
export function hashedEmail(email: string | undefined): string | null {
  const e = (email ?? "").trim().toLowerCase();
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e) ? sha256(e) : null;
}
export function hashedPhone(phone: string | undefined): string | null {
  const d = (phone ?? "").replace(/\D/g, "").replace(/^0+/, "");
  return d.length >= 10 && d.length <= 15 ? sha256(d) : null;
}

/** Meta's fbc: "fb.1.<creation time in ms>.<fbclid>", sent as is. */
export function fbcFor(fbclid: string, firstSeenMs: number | undefined, nowMs = Date.now()): string {
  const at = firstSeenMs && firstSeenMs > 0 && firstSeenMs <= nowMs ? Math.floor(firstSeenMs) : nowMs;
  return `fb.1.${at}.${fbclid.trim()}`;
}

export interface BuiltEvent { route: Route; event: Record<string, unknown> }

/**
 * The Meta event for this lead, or a reason it is not sent. `skip` is a
 * deliberate no (nothing mapped, not from an ad), not a failure.
 */
export function buildEvent(
  e: OutboundEvent, config: Record<string, string>, nowSeconds = Math.floor(Date.now() / 1000),
): BuiltEvent | { skip: string } {
  const route = routeFor(e.ids);
  if (!route) return { skip: "This lead did not come from a Meta ad (no click id or lead id on file), so there is nothing to credit." };
  if (route === "web" && !hashedEmail(e.email) && !hashedPhone(e.phone)) {
    return { skip: "A website lead needs an email or phone number to match with Meta, and this one has neither." };
  }

  const map = parseStageMap(config.stageMap);
  const label = (e.key === "lead.created" ? NEW_LEAD : (e.stage ?? "")).trim().toLowerCase();
  let name = map.get(label);
  // The raw lead event an Instant Form route needs first, even when unmapped.
  if (!name && route !== "whatsapp" && e.key === "lead.created") name = "Lead";
  if (!name) return { skip: label && label !== NEW_LEAD ? `The stage "${e.stage}" is not in your stage map, so it is not sent to Meta.` : "No event is mapped for a new lead." };

  if (route === "whatsapp") {
    const official = waEventName(name);
    if (!official) return { skip: `"${name}" is not an event name Meta accepts for WhatsApp ads. Use one of: ${META_WA_EVENT_NAMES.join(", ")}.` };
    const ev: Record<string, unknown> = {
      event_name: official, event_time: nowSeconds, action_source: "business_messaging", messaging_channel: "whatsapp",
      user_data: { whatsapp_business_account_id: config.wabaId?.trim() ?? "", ctwa_clid: e.ids!.ctwaClid },
    };
    const value = e.valueAmount ?? (Number(config.purchaseValue) > 0 ? Number(config.purchaseValue) : undefined);
    if (official === "Purchase" && value) ev.custom_data = { currency: (e.currency || config.currency || "INR").toUpperCase(), value };
    return { route, event: ev };
  }
  const custom_data = { event_source: "crm", lead_event_source: (config.leadSource || "Mindbird").slice(0, 60) };
  if (route === "crm") {
    return { route, event: { event_name: name, event_time: nowSeconds, action_source: "system_generated", user_data: { lead_id: e.ids!.metaLeadId }, custom_data } };
  }
  const em = hashedEmail(e.email), ph = hashedPhone(e.phone);
  return {
    route,
    event: {
      event_name: name, event_time: nowSeconds, action_source: "system_generated",
      user_data: { ...(em ? { em: [em] } : {}), ...(ph ? { ph: [ph] } : {}), fbc: fbcFor(e.ids!.fbclid!, e.ids!.fbclidAt, nowSeconds * 1000) },
      custom_data,
    },
  };
}

async function graph(path: string, token: string, init: RequestInit = {}): Promise<Response> {
  const sep = path.includes("?") ? "&" : "?";
  return fetch(`${GRAPH()}${path}${sep}access_token=${encodeURIComponent(token)}`, {
    ...init, headers: { "Content-Type": "application/json", ...(init.headers ?? {}) },
    redirect: "error", signal: AbortSignal.timeout(10000),
  }).catch(err => unreachable("Meta", err));
}

/** Meta's refusal, in words a business can act on. Never contains the token. */
function refusal(status: number, body: string): string {
  let msg = "";
  try { msg = (JSON.parse(body) as { error?: { message?: string } }).error?.message ?? ""; } catch { /* not JSON */ }
  if (status === 401 || /access token|session has expired|OAuth/i.test(msg)) return "Meta did not accept the access token. Create a new system-user token in Events Manager (with access to this dataset) and paste it here.";
  if (status === 403 || /permission|not authorized|does not have/i.test(msg)) return "That token does not have permission on this dataset. In Events Manager, give the system user access to the dataset.";
  if (/does not exist|cannot be loaded|unsupported get request/i.test(msg)) return "Meta cannot find that dataset ID. Copy it from Events Manager, Data sources.";
  return `Meta answered HTTP ${status}${msg ? `: ${msg.slice(0, 160)}` : ""}.`;
}

export const metaConversionsProvider: OutboundProvider = {
  async connect({ config, secrets }) {
    const token = (secrets.accessToken ?? "").trim();
    if (!token) return { ok: false, detail: "Paste the access token." };
    let datasetId = (config.datasetId ?? "").trim();
    const waba = (config.wabaId ?? "").trim();
    if (waba && !/^\d{5,20}$/.test(waba)) return { ok: false, detail: "The WhatsApp Business Account ID is digits only." };
    let created = "";
    if (!datasetId && waba) {
      // Meta's Business Messaging guide: POST /{waba_id}/dataset returns the
      // account's dataset, creating one if there is none.
      try {
        const res = await graph(`/${waba}/dataset`, token, { method: "POST" });
        const text = await res.text().catch(() => "");
        if (!res.ok) return { ok: false, detail: refusal(res.status, text) };
        datasetId = String((JSON.parse(text) as { id?: string }).id ?? "");
        created = " Mindbird found your WhatsApp account's dataset and saved its ID.";
      } catch (err) {
        return { ok: false, detail: err instanceof Error ? err.message : String(err) };
      }
    }
    if (!/^\d{5,20}$/.test(datasetId)) return { ok: false, detail: "The dataset ID is the number shown in Events Manager, Data sources. Digits only. Or leave it empty and give your WhatsApp Business Account ID, and Mindbird will find it." };
    const bad = [...parseStageMap(config.stageMap).values()].filter(n => !waEventName(n));
    try {
      const res = await graph(`/${datasetId}?fields=id,name`, token);
      if (!res.ok) return { ok: false, detail: refusal(res.status, await res.text().catch(() => "")) };
    } catch (err) {
      return { ok: false, detail: err instanceof Error ? err.message : String(err) };
    }
    const notes = [
      waba ? "" : " Add your WhatsApp Business Account ID to send Click-to-WhatsApp results.",
      bad.length ? ` Used for lead forms only: ${bad.join(", ")} (Meta accepts only its own event names for WhatsApp ads).` : "",
    ].join("");
    return { ok: true, detail: `Connected to your Meta dataset.${created}${notes}`, ...(created ? { config: { ...config, datasetId } } : {}) };
  },

  async send({ event, config, secrets }) {
    const token = (secrets.accessToken ?? "").trim();
    const datasetId = (config.datasetId ?? "").trim();
    if (!token || !/^\d{5,20}$/.test(datasetId)) throw new DeliveryError("The Meta connection is missing its token or dataset ID. Open the settings and save them again.");
    const built = buildEvent(event, config);
    if ("skip" in built) return { sent: false, detail: built.skip };
    if (built.route === "whatsapp" && !(config.wabaId ?? "").trim()) {
      throw new DeliveryError("Click-to-WhatsApp results need your WhatsApp Business Account ID. Add it in the settings.");
    }
    const res = await graph(`/${datasetId}/events`, token, {
      method: "POST", body: JSON.stringify({ data: [built.event], partner_agent: "mindbird" }),
    });
    const text = await res.text().catch(() => "");
    if (!res.ok) {
      // 4xx is Meta saying the event itself is wrong: sending it again changes nothing.
      if (res.status === 429 || res.status >= 500) failed("Meta", res.status, text);
      throw new DeliveryError(refusal(res.status, text));
    }
    let received = 1;
    try { received = Number((JSON.parse(text) as { events_received?: number }).events_received ?? 1); } catch { /* keep 1 */ }
    if (!received) throw new DeliveryError("Meta accepted the request but received no event. Check the event in Events Manager, Test events.");
    const via = built.route === "whatsapp" ? "Click-to-WhatsApp" : built.route === "crm" ? "lead form" : "website click";
    return { sent: true, detail: `Sent ${String(built.event.event_name)} to Meta (${via}).` };
  },
};

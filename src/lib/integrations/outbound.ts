// Events going OUT: Mindbird tells a business's other tools what just happened
// — a new lead arrived, a chat needs a person, someone opted out — so the team
// sees it in Slack and the CRM has the person.
//
// The other direction from the rest of this folder, on the same connections
// table, panel and event log. Three rules:
//
//  - It never slows or breaks a conversation. The work runs after the response
//    (after()), each connection is isolated from the others, and nothing here
//    throws to its caller.
//  - It only tells a business about its own customers. Whose event it is gets
//    fixed when it happens — the tenant context, the signed-in caller, or the
//    number the message arrived on — and every read names that business.
//  - It says what happened. Each delivery is a row in the connection's event
//    log, so "why didn't Slack get it?" has an answer in the panel.

import { after } from "next/server";
import { serviceDb } from "../supabase";
import { currentTenantId, callerTenantId } from "../tenantstore";
import { COMPANY_TENANT_ID } from "../tenant";
import { CATALOG, type OutboundEventKey } from "./catalog";
import { connectedWithSecrets, claimEvent, settleEvent, noteActivity, type Integration, type IntegrationSecrets } from "./store";
import { DeliveryError, setAnnouncer, type OutboundEvent, type OutboundContext, type OutboundProvider, type SendOutcome } from "./delivery";
import { slackProvider } from "./connectors/slack";
import { pipedriveProvider } from "./connectors/pipedrive";
import { freshsalesProvider } from "./connectors/freshsales";
import { googleSheetsProvider } from "./google/sheets";
import { metaConversionsProvider } from "./connectors/metaconversions";
import { googleAdsConversionsProvider } from "./connectors/googleadsconversions";

export { DeliveryError, failed } from "./delivery";
export type { OutboundEvent, OutboundContext, OutboundProvider, SendOutcome } from "./delivery";
export { phoneDigits, conversationEvent } from "./delivery";

export const OUTBOUND_PROVIDERS: Record<string, OutboundProvider> = {
  slack: slackProvider,
  pipedrive: pipedriveProvider,
  freshsales: freshsalesProvider,
  google_sheets: googleSheetsProvider,
  meta_conversions: metaConversionsProvider,
  google_ads_conversions: googleAdsConversionsProvider,
};

/** The catalogue's outbound tools that have a provider. */
const OUTBOUND_KINDS = CATALOG.filter(e => e.sends?.length && OUTBOUND_PROVIDERS[e.id]).map(e => e.id);

/**
 * The events a connection has ticked; all the tool supports when it has not
 * chosen. "none" is a deliberate choice of nothing (a Google Sheet used only
 * to message its rows).
 */
export function subscribedTo(row: Pick<Integration, "kind" | "config">, key: OutboundEventKey): boolean {
  const supported = CATALOG.find(e => e.id === row.kind)?.sends ?? [];
  if (!supported.includes(key)) return false;
  const chosen = (row.config.events ?? "").split(",").map(s => s.trim()).filter(Boolean);
  return chosen.length ? chosen.includes(key) : true;
}

/**
 * Tell this business's tools that `event` happened. Returns at once; the work
 * runs after the response.
 *
 * The tenant is read NOW, while the request's context is certainly present,
 * rather than inside the deferred callback.
 */
export function emitOutbound(event: OutboundEvent): void {
  const known = currentTenantId() ?? callerTenantId();
  const run = () => dispatchOutbound(event, known).then(() => undefined, err => {
    console.error(`[outbound] ${event.key} not delivered: ${err instanceof Error ? err.message : String(err)}`);
  });
  try { after(run); } catch { void run(); }   // after() exists only inside a request
}

/**
 * Whose event this is, when no context says: the number it arrived on decides.
 * With no number at all it is the env number, which is the company's own.
 */
async function tenantFor(event: OutboundEvent): Promise<string | null> {
  if (!event.channelId) return COMPANY_TENANT_ID;
  const { data, error } = await serviceDb().from("wa_channels").select("tenant_id").eq("id", event.channelId).maybeSingle();
  if (error || !data) return null;   // a number we cannot place is nobody's to be told about
  return (data as { tenant_id: string }).tenant_id ?? null;
}

export interface DeliveryResult { kind: string; outcome: "processed" | "ignored" | "failed"; detail: string }

/** Deliver to every subscribed connection of the event's business. Awaitable, for tests and the test button. */
export async function dispatchOutbound(event: OutboundEvent, knownTenant: string | null, opts: { retryDelayMs?: number } = {}): Promise<DeliveryResult[]> {
  const tenantId = knownTenant ?? (await tenantFor(event));
  if (!tenantId) return [];
  const connections = (await connectedWithSecrets(tenantId, OUTBOUND_KINDS)).filter(c => subscribedTo(c.row, event.key));
  if (!connections.length) return [];
  // Loaded here, not at the top: links.ts imports store.ts, which emits from
  // here, and a static import would close that cycle at module load.
  const { siteUrl, siteUrlUsable } = await import("../links");
  const portalUrl = siteUrlUsable() ? `${siteUrl()}/admin` : null;
  return Promise.all(connections.map(c => deliverOne(c.row, c.secrets, event, portalUrl, opts.retryDelayMs ?? 1500)));
}

async function deliverOne(row: Integration, secrets: IntegrationSecrets, event: OutboundEvent, portalUrl: string | null, retryDelayMs: number): Promise<DeliveryResult> {
  const provider = OUTBOUND_PROVIDERS[row.kind];
  const logId = await claimEvent(row, { externalId: event.dedupeKey ?? null, eventKey: event.key, phone: event.phone }).catch(() => null);
  // A conversion told to an ad platform goes once. The claim fails when this
  // key was already delivered (and did not fail); sending again would count the
  // same customer twice in the advertiser's results.
  if (event.dedupeKey && !logId) return { kind: row.kind, outcome: "ignored", detail: "Already sent to this connection." };
  const ctx: OutboundContext = { event, config: row.config, secrets, portalUrl };
  let result: DeliveryResult;
  try {
    let out: SendOutcome;
    try {
      out = await provider.send(ctx);
    } catch (err) {
      // One more try for what is plausibly passing — a rate limit, a 5xx, a
      // dropped connection. Anything else would only fail the same way again.
      if (!(err instanceof DeliveryError && err.retry)) throw err;
      await new Promise(r => setTimeout(r, retryDelayMs));
      out = await provider.send(ctx);
    }
    result = { kind: row.kind, outcome: out.sent ? "processed" : "ignored", detail: out.detail };
  } catch (err) {
    result = { kind: row.kind, outcome: "failed", detail: err instanceof Error ? err.message : String(err) };
  }
  if (logId) await settleEvent(logId, result.outcome, result.detail).catch(() => undefined);
  await noteActivity(row, result.outcome === "failed" ? { error: `${event.key}: ${result.detail}` } : { eventKey: event.key }).catch(() => undefined);
  return result;
}

/** A believable event for the panel's "Send a test" — clearly labelled as one. */
export function sampleEvent(): OutboundEvent {
  return {
    key: "lead.created", channelId: null, platform: "whatsapp", phone: "",
    name: "Test from Mindbird", text: "This is a test alert. Real ones look like this, with the lead's name, number and first message.",
  };
}

/**
 * Make emitOutbound what announce() calls. Run once at server start
 * (instrumentation.ts), so store.ts — which the portal's client bundle reaches
 * through its imports — can announce without importing next/server's after().
 */
export function installOutbound(): void {
  setAnnouncer(emitOutbound);
}

// What an outgoing delivery is made of: the event, what a tool's connector is
// handed, and how it says it could not deliver.
//
// Kept apart from outbound.ts, which imports every connector: a connector
// importing these from there would close an import cycle, and loading a
// connector on its own (as its tests do) would meet the registry before the
// connector exists.

import type { Platform } from "../channel-label";
import type { OutboundEventKey } from "./catalog";
import type { IntegrationSecrets } from "./store";
import type { Conversation } from "../store";

export interface OutboundEvent {
  key: OutboundEventKey;
  /** The number / account it happened on (wa_channels.id); null for the env number. */
  channelId: string | null;
  platform: Platform;
  /** True for a Facebook / Instagram lead form rather than a chat. */
  leadForm?: boolean;
  /** A real phone number, digits with country code — "" when there is none (an Instagram chat before they share one). */
  phone: string;
  /** What the team knows them as: a name, an @handle, "Website visitor". */
  name: string;
  email?: string;
  /** Their words: the first message of a new lead, the latest before a hand-off. */
  text?: string;
  /** Why it happened, when there is more to say: "replied STOP". */
  reason?: string;
  /** lead.stage_changed: the stage the lead has just reached, as the business names it. */
  stage?: string;
  /** What the lead is worth, when known (a purchase). */
  valueAmount?: number;
  currency?: string;
  /**
   * Meta's identifiers for the click or form this lead came from. Present only
   * for leads that came from a Meta ad; without one there is nothing to credit.
   */
  ids?: {
    ctwaClid?: string; metaLeadId?: string;
    /** Meta's website click id, and when we first saw it (ms) — Meta's fbc needs both. */
    fbclid?: string; fbclidAt?: number;
    /** Google's ad click id. */
    gclid?: string;
  };
  /**
   * Set when the same thing must reach a tool only once (a conversion told to an
   * ad platform). A second event with the same key is dropped, not re-sent.
   */
  dedupeKey?: string;
}

export interface OutboundContext {
  event: OutboundEvent;
  config: Record<string, string>;
  secrets: IntegrationSecrets;
  /** Where the team opens Mindbird, or null when no public address is set. */
  portalUrl: string | null;
}

/** sent=false is a deliberate skip (no phone for a CRM), not a failure. */
export interface SendOutcome { sent: boolean; detail: string }

export interface OutboundProvider {
  /** A live check of the credentials, before anything is saved. */
  connect(ctx: { config: Record<string, string>; secrets: IntegrationSecrets }): Promise<{ ok: boolean; detail: string; config?: Record<string, string> }>;
  /** Tell the tool. Throws DeliveryError when it could not. */
  send(ctx: OutboundContext): Promise<SendOutcome>;
}

/** A delivery that did not happen. `retry` when trying again moments later could work (a 429, a 5xx, a dropped connection). */
export class DeliveryError extends Error {
  constructor(message: string, readonly retry = false) { super(message); }
}

/** Throw a DeliveryError that says, in the tool's own terms, why it refused. */
export function failed(tool: string, status: number, body = ""): never {
  const why = body.replace(/\s+/g, " ").trim().slice(0, 160);
  throw new DeliveryError(`${tool} answered HTTP ${status}${why ? `: ${why}` : ""}`, status === 429 || status >= 500);
}

/**
 * The tool could not be reached at all. A timeout is NOT retried: the first
 * attempt may have landed, and a second would post or note twice.
 */
export function unreachable(tool: string, err: unknown): never {
  const timedOut = err instanceof Error && (err.name === "TimeoutError" || err.name === "AbortError");
  throw new DeliveryError(timedOut ? `${tool} did not answer in time` : `Could not reach ${tool}`, !timedOut);
}

/** Escape text for an HTML note (Pipedrive notes are HTML). */
export const escapeHtml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** Digits when `s` is a phone number, else "" — a web-chat id or an @handle can contain digits too. */
export function phoneDigits(s: string | null | undefined): string {
  const t = (s ?? "").replace(/[\s().-]/g, "");
  return /^\+?\d{8,15}$/.test(t) ? t.replace(/\D/g, "") : "";
}

/**
 * The event for something that happened in a conversation. Only WhatsApp's
 * identity is a phone number; elsewhere it is the number the person shared,
 * if they have.
 */
export function conversationEvent(key: OutboundEvent["key"], conv: Conversation, extra: Partial<OutboundEvent> = {}): OutboundEvent {
  return {
    key,
    channelId: conv.channelId,
    platform: conv.platform,
    phone: conv.platform === "whatsapp" ? phoneDigits(conv.phone) : phoneDigits(conv.leadPhone),
    name: conv.name || (conv.handle ? `@${conv.handle}` : ""),
    text: conv.lastMessage ?? undefined,
    ...extra,
  };
}

// ── Announcing from code the browser bundle can reach ────────────────────────
//
// store.ts announces hand-offs and opt-outs, and the admin page's client bundle
// reaches store.ts through its imports. Delivery needs next/server's after(),
// which the build refuses anywhere in that bundle. So store.ts calls
// announce(), which knows nothing about Next, and outbound.ts installs the real
// handler at server start (instrumentation.ts). It lives on globalThis so the
// startup hook and the route bundles see the same one, however they were
// compiled. Not installed — a test, a script — means nothing is announced.

type Announcer = (event: OutboundEvent) => void;
const ANNOUNCER = Symbol.for("mindbird.outbound.announcer");
const slot = globalThis as unknown as Record<symbol, Announcer | undefined>;

export function setAnnouncer(fn: Announcer | undefined): void {
  slot[ANNOUNCER] = fn;
}

/** Tell the business's tools, if outbound delivery is installed. Never throws. */
export function announce(event: OutboundEvent): void {
  try { slot[ANNOUNCER]?.(event); } catch { /* an announcement must never break the caller */ }
}

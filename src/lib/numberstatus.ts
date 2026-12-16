// Is each WhatsApp number actually connected? One plain answer per number, for
// the Numbers list (15 Dec 2026).
//
// System health showed rows of red while chats kept arriving, and the Numbers
// list said nothing at all, so nobody could tell which line worked. That day
// two lines had dropped off Meta and two newer ones had never finished
// connecting: nothing from those four reached Mindbird or the CRM.
//
// numberstate.ts answers a narrower question ("may a broadcast start from this
// number?") and blocks sends on it, so it is left alone. This adds Meta's
// health_status, which is what tells "connected" from "connected, but Meta
// refuses new conversations because the account has no payment method".
//
// Meta's codes, as seen on this account:
//   141006  payment method problem: conversations started through the API are
//           blocked (a phone-app number still starts chats from the phone);
//           replies inside the customer's 24-hour window still go out
//   141000  number not linked (goes with status PENDING)
//   138024 / 138025  informational; present on numbers that work normally

import { extFetch } from "./extfetch";
import type { ChannelCreds } from "./channels";

export type ConnectionState = "connected" | "replies_only" | "cannot_send" | "not_connected" | "restricted" | "unknown";
// `short` is the few words shown on the number's card; `detail` is the full
// explanation and how to fix it, shown in Edit (16 Dec 2026: the full text on
// every card made the list a wall of red).
export interface NumberStatus { state: ConnectionState; label: string; short: string; detail: string }

interface HealthEntity { entity_type?: string; can_send_message?: string; errors?: { error_code?: number }[] }
export interface MetaPhoneAnswer {
  status?: string;
  platform_type?: string;
  health_status?: { can_send_message?: string; entities?: HealthEntity[] };
  error?: { code?: number; message?: string };
}

const GRAPH = "https://graph.facebook.com/v22.0";
const TTL_MS = 5 * 60_000;
const cache = new Map<string, { at: number; value: NumberStatus }>();

const UNKNOWN: NumberStatus = { state: "unknown", label: "Not checked", short: "Couldn't reach Meta just now", detail: "Mindbird couldn't check this number with Meta just now. It will try again the next time this page opens." };

// How to bring a number back depends on how it was connected: a number that
// stays on the WhatsApp Business phone app is linked by scanning a code from
// that phone; any other number goes through the normal Facebook sign-in.
// Always through the number's OWN "Reconnect this number" (under Edit): the
// top-level "Connect existing app number" made a second entry and split the
// person's chats between two rows (15 Dec 2026).
const howToReconnect = (coex: boolean | undefined) => coex
  ? "To bring it back, open Edit on this number and press Reconnect this number: the person who uses this phone scans a code from the WhatsApp Business app. It comes back on this same entry, with its chats."
  : "To bring it back, open Edit on this number, press Reconnect this number and sign in with Facebook. It comes back on this same entry, with its chats.";

/** Pure: Meta's answer about one phone number → one plain status. */
export function describeNumber(resp: MetaPhoneAnswer | null, opts: { coex?: boolean } = {}): NumberStatus {
  if (!resp) return UNKNOWN;
  if (resp.error) {
    const m = resp.error.message ?? "";
    if (resp.error.code === 100 || /does not exist|cannot be loaded|missing permissions/i.test(m)) {
      return { state: "not_connected", label: "Not connected", short: "Meta no longer finds this number", detail: `Meta no longer finds this number for Mindbird, so its messages don't reach Mindbird or your CRM. ${howToReconnect(opts.coex)}` };
    }
    return UNKNOWN;
  }

  const status = (resp.status ?? "").toUpperCase();
  if (status === "PENDING" || resp.platform_type === "NOT_APPLICABLE") {
    return { state: "not_connected", label: "Not connected", short: "Setup never finished at Meta", detail: `Connecting this number was never finished at Meta, so its messages don't reach Mindbird or your CRM. ${howToReconnect(opts.coex)}` };
  }
  if (status === "DISCONNECTED" || status === "DELETED" || status === "MIGRATED") {
    return { state: "not_connected", label: "Not connected", short: "Meta disconnected this number", detail: `Meta has disconnected this number, so its messages don't reach Mindbird or your CRM. ${howToReconnect(opts.coex)}` };
  }
  if (status === "BANNED" || status === "RESTRICTED" || status === "FLAGGED") {
    return { state: "restricted", label: "Restricted", short: "Meta has restricted this number", detail: "Meta has restricted this number, so it can't send messages. Check it in WhatsApp Manager." };
  }

  const hs = resp.health_status;
  if ((hs?.can_send_message ?? "").toUpperCase() === "BLOCKED") {
    const codes = (hs?.entities ?? []).flatMap(e => (e.errors ?? []).map(x => x.error_code)).filter((c): c is number => typeof c === "number");
    if (codes.includes(141006)) {
      // A phone-app (coexistence) number still starts chats from the phone, and
      // those are free; only what Mindbird starts through the API is billed and
      // so blocked. Saying "blocks new conversations" there was wrong.
      return {
        state: "replies_only", label: "Replies only",
        short: opts.coex ? "Mindbird can't start chats (no payment method)" : "Can't start new chats (no payment method)",
        detail: opts.coex
          ? "Chats your team starts from the WhatsApp Business app on the phone still work and are free. Only messages Mindbird starts (templates, broadcasts and automations) are blocked, because this number's WhatsApp account has no working payment method. Messages still come in, and replies to people who wrote in the last 24 hours still go out. To let Mindbird start chats too, add a payment method to this number's WhatsApp account in Meta Business Manager, under Billing."
          : "Meta blocks new conversations from this number because its WhatsApp account has no working payment method. Messages still come in, and replies to people who wrote in the last 24 hours still go out. Add a payment method in Meta Business Manager, under Billing.",
      };
    }
    const shown = codes.filter(c => c !== 138024 && c !== 138025);
    return { state: "cannot_send", label: "Can't send", short: "Meta says it can't send right now", detail: `Meta says this number can't send messages right now${shown.length ? ` (code ${shown.join(", ")})` : ""}. Check it in WhatsApp Manager.` };
  }

  return { state: "connected", label: "Connected", short: "Working", detail: "Messages come in and go out through Mindbird." };
}

/** Drop a number's remembered status, so the next check asks Meta (after a reconnect). */
export function forgetNumberStatus(phoneId: string): void {
  if (phoneId) cache.delete(phoneId);
}

/** One number's status from Meta. Never throws; a failed check is "Not checked" and is not cached. */
export async function numberStatus(creds: Pick<ChannelCreds, "phoneId" | "token"> & { coex?: boolean }): Promise<NumberStatus> {
  if (!creds.phoneId || !creds.token) return UNKNOWN;
  const hit = cache.get(creds.phoneId);
  if (hit && Date.now() - hit.at < TTL_MS) return hit.value;
  let value: NumberStatus;
  try {
    const res = await extFetch(`${GRAPH}/${encodeURIComponent(creds.phoneId)}?fields=status,platform_type,health_status`, {
      headers: { Authorization: `Bearer ${creds.token}` }, cache: "no-store",
    });
    value = describeNumber(await res.json().catch(() => null), { coex: creds.coex });
  } catch { value = UNKNOWN; }
  if (value.state !== "unknown") cache.set(creds.phoneId, { at: Date.now(), value });
  return value;
}

/**
 * Pure: the newest incoming message per number, from rows sorted newest first.
 *
 * `complete` says the rows are the whole window. Only then does a number with
 * no row mean "nothing came in" (null); otherwise the window was cut off and
 * the number is left out rather than wrongly reported as silent.
 */
export function latestInbound(rows: { channel_id: string | null; created_at: string }[], complete: boolean, ids: string[]): Record<string, string | null> {
  const out: Record<string, string | null> = {};
  const wanted = new Set(ids);
  for (const r of rows) {
    if (!r.channel_id || !wanted.has(r.channel_id)) continue;
    if (!(r.channel_id in out) || r.created_at > (out[r.channel_id] ?? "")) out[r.channel_id] = r.created_at;
  }
  if (complete) for (const id of ids) if (!(id in out)) out[id] = null;
  return out;
}

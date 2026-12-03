// Can this WhatsApp number send at all, as Meta sees it?
//
// A broadcast from a number Meta no longer finds, or whose registration was never
// finished, was accepted, queued and then failed message by message, and the
// broadcast screen blamed "no approved templates". Checked once per number here
// (cached a few minutes: Meta's app-wide call limit is shared by every business)
// and said in plain words.

import { extFetch } from "./extfetch";
import type { ChannelCreds } from "./channels";

export type NumberStateKind = "ok" | "not_registered" | "disconnected" | "restricted" | "unknown";
export interface NumberState { state: NumberStateKind; message: string }

const GRAPH = "https://graph.facebook.com/v22.0";
const TTL_MS = 5 * 60_000;
const cache = new Map<string, { at: number; value: NumberState }>();

/** Pure: Meta's answer about a phone number → what it means for sending. */
export function classifyNumber(resp: { status?: string; platform_type?: string; error?: { code?: number; message?: string } } | null): NumberState {
  if (!resp) return { state: "unknown", message: "" };
  if (resp.error) {
    const m = resp.error.message ?? "";
    if (resp.error.code === 100 || /does not exist|cannot be loaded|missing permissions/i.test(m)) {
      return { state: "disconnected", message: "This number is no longer connected: Meta can't find it for Mindbird. Reconnect it in Numbers before sending from it." };
    }
    return { state: "unknown", message: "" };
  }
  const status = (resp.status ?? "").toUpperCase();
  if (status === "PENDING" || resp.platform_type === "NOT_APPLICABLE") {
    return { state: "not_registered", message: "This number's WhatsApp registration was never finished, so it can't send messages yet. Finish connecting it in Numbers." };
  }
  if (status === "DISCONNECTED" || status === "DELETED" || status === "MIGRATED") {
    return { state: "disconnected", message: "This number is disconnected from WhatsApp. Reconnect it in Numbers before sending from it." };
  }
  if (status === "BANNED" || status === "RESTRICTED" || status === "FLAGGED") {
    return { state: "restricted", message: "Meta has restricted this number, so it can't send broadcasts. Check its status in WhatsApp Manager." };
  }
  return { state: "ok", message: "" };
}

/** The number's state. Never throws: a failed check is "unknown", which never blocks a send. */
export async function numberState(creds: ChannelCreds | undefined | null): Promise<NumberState> {
  if (!creds?.phoneId || !creds.token) return { state: "unknown", message: "" };
  const hit = cache.get(creds.phoneId);
  if (hit && Date.now() - hit.at < TTL_MS) return hit.value;
  let value: NumberState;
  try {
    const res = await extFetch(`${GRAPH}/${encodeURIComponent(creds.phoneId)}?fields=status,platform_type`, {
      headers: { Authorization: `Bearer ${creds.token}` }, cache: "no-store",
    });
    value = classifyNumber(await res.json().catch(() => null));
  } catch { value = { state: "unknown", message: "" }; }
  if (value.state !== "unknown") cache.set(creds.phoneId, { at: Date.now(), value });
  return value;
}

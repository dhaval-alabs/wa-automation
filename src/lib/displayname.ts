// A WhatsApp number's display name — the name people see on its messages.
//
// Meta reviews every change. A request sits under new_display_name /
// new_name_status until Meta decides; once APPROVED it shows only after the
// number is re-registered (POST /{phone}/register with its two-step PIN), which
// Meta allows for 14 days after approval. Up to 10 requests per 30 days.

import { getCreds } from "./whatsapp";
import { extFetch } from "./extfetch";
import type { ChannelCreds } from "./channels";

const GRAPH = "https://graph.facebook.com/v22.0";

export interface DisplayName {
  name: string;
  status: string;               // name_status of the current name
  requested: string | null;     // a change under review, or approved but not applied
  requestedStatus: string;      // NONE / PENDING_REVIEW / APPROVED / DECLINED …
  canApply: boolean;            // approved, waiting for the re-register
}

type Result = { ok: true } | { ok: false; error: string };

function metaError(j: unknown, status: number): string {
  const e = (j as { error?: { error_user_msg?: string; message?: string } })?.error;
  return e?.error_user_msg || e?.message || `HTTP ${status}`;
}

export async function getDisplayName(channel?: ChannelCreds): Promise<DisplayName | { error: string }> {
  const { token, phoneId } = getCreds(channel);
  if (!token || !phoneId) return { error: "WhatsApp credentials not configured" };
  const r = await extFetch(`${GRAPH}/${encodeURIComponent(phoneId)}?fields=verified_name,name_status,new_display_name,new_name_status`, {
    headers: { Authorization: `Bearer ${token}` }, cache: "no-store",
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) return { error: metaError(j, r.status) };
  const requested = (j.new_display_name as string | undefined)?.trim() || null;
  const requestedStatus = (j.new_name_status as string | undefined) ?? "NONE";
  return {
    name: (j.verified_name as string) ?? "",
    status: (j.name_status as string) ?? "",
    requested,
    requestedStatus,
    canApply: !!requested && requestedStatus === "APPROVED" && requested !== j.verified_name,
  };
}

export async function requestDisplayName(name: string, channel?: ChannelCreds): Promise<Result> {
  const clean = (name ?? "").trim().replace(/\s+/g, " ");
  if (clean.length < 3 || clean.length > 100) return { ok: false, error: "A display name is 3 to 100 characters." };
  const { token, phoneId } = getCreds(channel);
  if (!token || !phoneId) return { ok: false, error: "WhatsApp credentials not configured" };
  const r = await extFetch(`${GRAPH}/${encodeURIComponent(phoneId)}?new_display_name=${encodeURIComponent(clean)}`, {
    method: "POST", headers: { Authorization: `Bearer ${token}` },
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || j?.success === false) return { ok: false, error: metaError(j, r.status) };
  return { ok: true };
}

/** Re-register the number so an approved name takes effect. The PIN is used for this call only. */
export async function applyDisplayName(pin: string, channel?: ChannelCreds): Promise<Result> {
  if (!/^\d{6}$/.test(pin ?? "")) return { ok: false, error: "The two-step verification PIN is 6 digits." };
  const { token, phoneId } = getCreds(channel);
  if (!token || !phoneId) return { ok: false, error: "WhatsApp credentials not configured" };
  const r = await extFetch(`${GRAPH}/${encodeURIComponent(phoneId)}/register`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify({ messaging_product: "whatsapp", pin }),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || j?.success === false) return { ok: false, error: metaError(j, r.status) };
  return { ok: true };
}

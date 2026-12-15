// Letting go of a WhatsApp account at Meta when a number leaves Mindbird
// (15 Dec 2026).
//
// Deleting a number used to remove only Mindbird's row. Meta kept the WhatsApp
// account in the business portfolio AND kept sending its messages to Mindbird,
// so dead accounts piled up there (Pooja's and Devaki's old ones).
//
// What Mindbird can and cannot do about it:
//   • Meta has no API that deletes a WhatsApp account, and Embedded Signup
//     ignores a WhatsApp account id passed in advance, so deleting the account
//     stays a Meta Business Suite step for an admin of the portfolio.
//   • Mindbird CAN unsubscribe itself (DELETE /<waba>/subscribed_apps removes
//     the app that owns the key, which is ours), so Meta stops sending that
//     account's messages here. Never while another number still uses the
//     account: that would silently cut that number off. The caller decides
//     "shared" first, and must fail closed when it can't tell.
//
// Every outcome comes back with one plain sentence naming the account (name and
// ID), because a portfolio holding several "AnalytixLabs - AnalytixLabs LLP"
// accounts can only be cleaned up by ID.

const GRAPH = `https://graph.facebook.com/${process.env.META_GRAPH_VERSION || "v22.0"}`;
const TIMEOUT_MS = 8000;

export type WabaReleaseReason = "shared" | "check_failed" | "no_access" | "no_key" | "meta_refused";
export interface WabaRelease {
  id: string;
  name: string | null;
  disconnected: boolean;
  reason?: WabaReleaseReason;
  note: string;
}

const WHERE_TO_DELETE = "To remove it from your business portfolio as well, an admin of the portfolio can delete it in Meta Business Suite under Settings → Accounts → WhatsApp accounts. Check first that it holds no number you still use.";

const called = (id: string, name: string | null) => (name ? `the WhatsApp account "${name}" (ID ${id})` : `the WhatsApp account with ID ${id}`);

/** The plain sentence for one outcome. Pure, so every wording is testable. */
export function releaseNote(r: Omit<WabaRelease, "note">, metaSaid?: string): string {
  const acct = called(r.id, r.name);
  if (r.disconnected) return `Mindbird has disconnected from ${acct}, so Meta no longer sends its messages to Mindbird. ${WHERE_TO_DELETE}`;
  switch (r.reason) {
    case "shared": return `Mindbird is still connected to ${acct} because another number in Mindbird uses it. Nothing was changed at Meta.`;
    case "check_failed": return `Mindbird couldn't check whether another number uses ${acct}, so it left it connected at Meta to be safe.`;
    case "no_access": return `Meta no longer lets Mindbird reach ${acct}, so there was nothing to disconnect. ${WHERE_TO_DELETE}`;
    case "no_key": return `Mindbird has no working key for ${acct}, so it couldn't disconnect from it at Meta. ${WHERE_TO_DELETE}`;
    default: return `Meta didn't let Mindbird disconnect from ${acct}${metaSaid ? ` (Meta said: ${metaSaid})` : ""}. ${WHERE_TO_DELETE}`;
  }
}

async function graph(path: string, token: string, method: "GET" | "DELETE"): Promise<{ ok: boolean; body: { name?: string; success?: boolean; error?: { code?: number; message?: string } } }> {
  try {
    const r = await fetch(`${GRAPH}/${path}`, { method, headers: { Authorization: `Bearer ${token}` }, cache: "no-store", signal: AbortSignal.timeout(TIMEOUT_MS) });
    return { ok: r.ok, body: await r.json().catch(() => ({})) };
  } catch (e) {
    return { ok: false, body: { error: { message: e instanceof Error ? e.message : "no answer from Meta" } } };
  }
}

// "Object does not exist / cannot be loaded due to missing permissions": the
// account is gone, or Mindbird no longer has it. Either way there is no
// subscription of ours left to remove.
const isNoAccess = (e?: { code?: number; message?: string }) =>
  e?.code === 100 || /does not exist|cannot be loaded|missing permissions/i.test(e?.message ?? "");

/**
 * Unsubscribe Mindbird from one WhatsApp account, with the number's own key.
 * `shared` must already be decided by the caller (wabaStillUsed); a shared
 * account is never touched. Never throws.
 */
export async function disconnectWaba(wabaId: string, token: string, opts: { shared: boolean }): Promise<WabaRelease> {
  const id = wabaId.trim();
  const done = (r: Omit<WabaRelease, "note">, metaSaid?: string): WabaRelease => ({ ...r, note: releaseNote(r, metaSaid) });
  if (!token) return done({ id, name: null, disconnected: false, reason: "no_key" });

  // The name first: once unsubscribed, the key may no longer read it.
  const about = await graph(`${encodeURIComponent(id)}?fields=name`, token, "GET");
  const name = about.ok && typeof about.body.name === "string" && about.body.name.trim() ? about.body.name.trim() : null;

  if (opts.shared) return done({ id, name, disconnected: false, reason: "shared" });

  const off = await graph(`${encodeURIComponent(id)}/subscribed_apps`, token, "DELETE");
  if (off.ok && off.body.success !== false) return done({ id, name, disconnected: true });
  if (isNoAccess(off.body.error)) return done({ id, name, disconnected: false, reason: "no_access" });
  return done({ id, name, disconnected: false, reason: "meta_refused" }, off.body.error?.message);
}

/** The outcome when the caller couldn't tell whether the account is shared. */
export function keptForSafety(wabaId: string): WabaRelease {
  const r = { id: wabaId.trim(), name: null, disconnected: false, reason: "check_failed" as const };
  return { ...r, note: releaseNote(r) };
}

// Website web-chat widget helpers — shared by the public widget endpoints.
//
// The widget runs on the customer's OWN website (a different origin), so the
// public endpoints (/api/widget/*) are cross-origin and unauthenticated. They're
// secured by (1) a public site key that routes to one channel and (2) an optional
// per-channel origin allowlist. An empty allowlist allows any origin (quick-start
// / dev); set origins to lock the key to your domains.

export type WebchatOrigin = string | null | undefined;

// Normalize an Origin header to scheme://host (drops any path/trailing slash).
function normOrigin(origin: WebchatOrigin): string {
  if (!origin) return "";
  try { const u = new URL(origin); return `${u.protocol}//${u.host}`; }
  catch { return origin.trim().replace(/\/$/, ""); }
}

// True if this request origin may use the channel. Empty allowlist = allow any.
export function originAllowed(origin: WebchatOrigin, allowed: string[]): boolean {
  if (!allowed.length) return true;
  const o = normOrigin(origin);
  if (!o) return false;
  return allowed.some(a => normOrigin(a) === o);
}

// CORS headers for the widget endpoints. Echoes the caller's origin (we've
// already validated it via site key + allowlist), so credentials aren't used.
export function corsHeaders(origin: WebchatOrigin): Record<string, string> {
  return {
    "Access-Control-Allow-Origin": origin || "*",
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
    "Access-Control-Max-Age": "86400",
    "Vary": "Origin",
  };
}

// The conversation identifier for a web-chat visitor. Visitors have no phone;
// the widget generates an id in localStorage and we key the conversation on
// web:<id>.
export function webchatConvId(visitorId: string): string {
  return `web:${visitorId.trim().slice(0, 80)}`;
}

/**
 * Is this a visitor id we are willing to key a conversation on?
 *
 * ── What this does and does not protect against ─────────────────────────────
 *
 * The id arrives in the request body, so it is whatever the caller says it is.
 * Guessing another visitor's id means reading their chat through /poll, and no
 * format check prevents guessing — only entropy does, which is why the loader
 * now mints a crypto.randomUUID() where the browser has one.
 *
 * What this DOES stop is the rest of it: an id with a newline in it, an id
 * three characters long chosen to collide with somebody, an id carrying
 * punctuation into the conversation keys that appear in logs and in queries.
 * Cheap, and it removes a whole class of "what happens if I send…".
 *
 * The rule is deliberately loose about SHAPE and strict about CHARACTERS,
 * because ids already in visitors' localStorage are not UUIDs — they are
 * "v_" + Math.random() + Date.now() in base 36, minted by earlier versions of
 * the loader. Demanding a UUID here would log out every existing visitor and
 * orphan their conversation mid-sentence, to protect against an attack that a
 * format check does not protect against anyway.
 */
export function validVisitorId(id: string): boolean {
  return /^[A-Za-z0-9_-]{8,80}$/.test((id ?? "").trim());
}

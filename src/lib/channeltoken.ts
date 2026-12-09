// Sealing for the Meta access token on each number (wa_channels.access_token).
//
// The tokens sat in the database as plain text, so a database or backup leak
// handed over a live token for every business's number (audit WABA-012). They
// are sealed with AES-256-GCM under CHANNEL_TOKEN_KEY.
//
// A key of its own on purpose. Everything else is derived from
// ADMIN_JWT_SECRET (audit WABA-032), and rotating that would make every stored
// token unreadable: every number would stop sending at once. It also lets the
// same key sit in .env.local, so local scripts can still read the tokens.
//
// Rolled out without a flag day:
//   • no CHANNEL_TOKEN_KEY  → tokens are written and read plain, as before
//   • key set               → new and re-saved tokens are sealed; plain ones
//                             still read until scripts/seal-channel-tokens.mjs
//                             seals them
// A sealed token that cannot be opened (key missing or changed) reads as NO
// token, which every sender already reports as "credentials not configured".
// Never as the sealed text, which Meta would reject with a confusing error.

import { createCipheriv, createDecipheriv, createHash, randomBytes } from "crypto";

const TAG = "ct1.";

function key(): Buffer | null {
  const k = (process.env.CHANNEL_TOKEN_KEY ?? "").trim();
  return k ? createHash("sha256").update(k).digest() : null;
}

let warned = false;
function warnOnce(why: string): void {
  if (warned) return;
  warned = true;
  console.error(JSON.stringify({ tag: "channel_token_unreadable", why }));
}

/** What to store for `plain`: sealed when CHANNEL_TOKEN_KEY is set, else as is. */
export function sealToken(plain: string): string {
  const t = (plain ?? "").trim();
  const k = key();
  if (!t || !k) return t;
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", k, iv);
  const ct = Buffer.concat([c.update(t, "utf8"), c.final()]);
  return `${TAG}${iv.toString("base64url")}.${c.getAuthTag().toString("base64url")}.${ct.toString("base64url")}`;
}

/** The usable token from what was stored. Plain values pass through. */
export function openToken(stored: string | null | undefined): string {
  const s = stored ?? "";
  if (!s.startsWith(TAG)) return s;
  const k = key();
  if (!k) { warnOnce("a token is sealed but CHANNEL_TOKEN_KEY is not set"); return ""; }
  try {
    const [iv, tag, ct] = s.slice(TAG.length).split(".");
    const d = createDecipheriv("aes-256-gcm", k, Buffer.from(iv, "base64url"));
    d.setAuthTag(Buffer.from(tag, "base64url"));
    return Buffer.concat([d.update(Buffer.from(ct, "base64url")), d.final()]).toString("utf8");
  } catch {
    warnOnce("a sealed token did not open with CHANNEL_TOKEN_KEY (key changed?)");
    return "";
  }
}

export const isSealedToken = (s: string | null | undefined): boolean => (s ?? "").startsWith(TAG);

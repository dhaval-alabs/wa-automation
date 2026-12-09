// Plain-JS twin of src/lib/channeltoken.ts, for scripts that read
// wa_channels.access_token straight from the database. Same format ("ct1."),
// same key (CHANNEL_TOKEN_KEY). Keep the two in step:
// src/lib/__tests__/audit-channel-token-sealing.test.ts checks they agree.
import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";

const TAG = "ct1.";
const keyOf = raw => (raw ?? "").trim() ? createHash("sha256").update(raw.trim()).digest() : null;

export function sealToken(plain, rawKey) {
  const t = (plain ?? "").trim();
  const k = keyOf(rawKey);
  if (!t || !k) return t;
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", k, iv);
  const ct = Buffer.concat([c.update(t, "utf8"), c.final()]);
  return `${TAG}${iv.toString("base64url")}.${c.getAuthTag().toString("base64url")}.${ct.toString("base64url")}`;
}

export function openToken(stored, rawKey) {
  const s = stored ?? "";
  if (!s.startsWith(TAG)) return s;
  const k = keyOf(rawKey);
  if (!k) throw new Error("A channel token is sealed: put CHANNEL_TOKEN_KEY in .env.local (the same value as in Vercel).");
  const [iv, tag, ct] = s.slice(TAG.length).split(".");
  const d = createDecipheriv("aes-256-gcm", k, Buffer.from(iv, "base64url"));
  d.setAuthTag(Buffer.from(tag, "base64url"));
  return Buffer.concat([d.update(Buffer.from(ct, "base64url")), d.final()]).toString("utf8");
}

export const isSealed = s => (s ?? "").startsWith(TAG);

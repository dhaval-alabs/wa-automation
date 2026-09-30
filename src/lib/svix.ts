// Verifying a Svix-signed webhook, which is what Resend sends.
//
// Written out rather than pulled in as a dependency: the whole algorithm is
// twenty lines, and the alternative is a package in the server bundle for one
// HMAC. It follows the published scheme exactly, and svix.test.ts drives it
// with vectors built from that spec.
//
// ── The three things that make this a real check ───────────────────────────
//
// 1. The signed payload is `{id}.{timestamp}.{body}` over the RAW body. Parse
//    the JSON first and re-serialise it and the bytes change, so the
//    signature will not match — the caller must hand us the exact text it
//    received.
//
// 2. The header can carry SEVERAL signatures, space separated, each prefixed
//    with a version (`v1,<base64>`), because Svix rotates secrets by sending
//    both. Checking only the first rejects every request during a rotation.
//
// 3. Timestamp tolerance. A valid signature is valid forever without it, so
//    anyone who captures one request can replay it indefinitely. Five minutes
//    either side is Svix's own window; the future side matters too, because
//    clock skew is real and a far-future timestamp is a forged one.
//
// Comparison is constant-time, like every other secret comparison here.

import { createHmac, timingSafeEqual } from "crypto";

export const SVIX_TOLERANCE_SEC = 5 * 60;

export interface SvixHeaders {
  id: string | null;
  timestamp: string | null;
  signature: string | null;
}

export type SvixResult =
  | { ok: true }
  | { ok: false; reason: string };

const eq = (a: string, b: string): boolean => {
  const ba = Buffer.from(a), bb = Buffer.from(b);
  return ba.length === bb.length && timingSafeEqual(ba, bb);
};

/**
 * Verify a Svix signature over the raw request body.
 *
 * `secret` is the `whsec_...` value from the provider dashboard. The prefix is
 * a label, not part of the key, and the rest is base64 — getting that wrong
 * is the usual reason a correct implementation still fails.
 */
export function verifySvix(
  rawBody: string,
  headers: SvixHeaders,
  secret: string,
  nowMs: number = Date.now(),
): SvixResult {
  const key = (secret ?? "").trim();
  if (!key) return { ok: false, reason: "no signing secret configured" };
  const { id, timestamp, signature } = headers;
  if (!id || !timestamp || !signature) return { ok: false, reason: "missing svix headers" };

  const ts = Number(timestamp);
  if (!Number.isFinite(ts)) return { ok: false, reason: "bad timestamp" };
  const skew = Math.abs(nowMs / 1000 - ts);
  if (skew > SVIX_TOLERANCE_SEC) return { ok: false, reason: "timestamp outside tolerance" };

  // whsec_ is a label; the key material is the base64 after it.
  const raw = key.startsWith("whsec_") ? key.slice(6) : key;
  let keyBytes: Buffer;
  try {
    keyBytes = Buffer.from(raw, "base64");
  } catch {
    return { ok: false, reason: "signing secret is not base64" };
  }
  if (!keyBytes.length) return { ok: false, reason: "signing secret is empty" };

  const expected = createHmac("sha256", keyBytes)
    .update(`${id}.${timestamp}.${rawBody}`)
    .digest("base64");

  // Several signatures can arrive at once during a secret rotation. Any one
  // matching is a pass; checking only the first fails every rotation.
  for (const part of signature.split(" ")) {
    const [version, value] = part.split(",");
    if (version !== "v1" || !value) continue;
    if (eq(value, expected)) return { ok: true };
  }
  return { ok: false, reason: "signature mismatch" };
}

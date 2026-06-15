import crypto from "crypto";

export function constEq(provided: string, expected: string | undefined): boolean {
  if (!expected) return false;
  const a = Buffer.from(provided), b = Buffer.from(expected);
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

// Verifies Meta's X-Hub-Signature-256 over the RAW request body. FAIL-CLOSED:
// a missing/empty app secret rejects the request (never processes unsigned
// payloads). Constant-time compare. Pass the exact bytes read via req.text().
export function verifyMetaSignature(raw: string, sigHeader: string | null, secret: string | undefined): boolean {
  if (!secret) {
    console.error("[webhook] Meta app secret not configured — rejecting (fail-closed)");
    return false;
  }
  const sig = sigHeader ?? "";
  if (!sig.startsWith("sha256=")) return false;
  const expected = "sha256=" + crypto.createHmac("sha256", secret).update(raw, "utf8").digest("hex");
  const a = Buffer.from(sig), b = Buffer.from(expected);
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

function bearer(req: Request): string {
  const h = req.headers.get("authorization") ?? "";
  return h.startsWith("Bearer ") ? h.slice(7) : "";
}

export function apiKeyOk(req: Request): boolean {
  return constEq(bearer(req), process.env.BROADCAST_API_KEY);
}

export function cronOk(req: Request): boolean {
  return constEq(bearer(req), process.env.CRON_SECRET);
}

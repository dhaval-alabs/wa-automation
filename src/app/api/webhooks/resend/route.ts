import { NextResponse } from "next/server";
import { verifySvix } from "@/lib/svix";
import { applyEmailEvent } from "@/lib/emaillog";

export const dynamic = "force-dynamic";

// POST /api/webhooks/resend — what happened to the mail we sent.
//
// Resend signs with Svix. Without this endpoint every row in the owner
// console's mail log stays on "Sent" for ever, which reads exactly like a
// delivery outage; with it, Delivered / Opened / Bounced become real.
//
// ── Fail closed ────────────────────────────────────────────────────────────
//
// No secret configured means no verification is possible, and an unverified
// webhook that writes to our database is an open endpoint anybody can post
// delivery events to. So it refuses rather than trusting the body, and says
// which of the two it is doing. The same stance apiauth.ts takes for Meta.
export async function POST(req: Request) {
  const secret = (process.env.RESEND_WEBHOOK_SECRET ?? "").trim();
  if (!secret) {
    console.error("[resend webhook] RESEND_WEBHOOK_SECRET not set — rejecting (fail-closed)");
    return NextResponse.json({ error: "Webhook not configured" }, { status: 503 });
  }

  // The RAW body. Signature is over the exact bytes received, so parsing
  // first and re-serialising would change them and never match.
  let raw: string;
  try {
    raw = await req.text();
  } catch {
    return NextResponse.json({ error: "Unreadable body" }, { status: 400 });
  }

  const v = verifySvix(raw, {
    id: req.headers.get("svix-id"),
    timestamp: req.headers.get("svix-timestamp"),
    signature: req.headers.get("svix-signature"),
  }, secret);

  if (!v.ok) {
    // The reason is logged, never returned: telling an unauthenticated caller
    // WHY their forgery failed helps them make a better one.
    console.warn(JSON.stringify({ tag: "resend_webhook_rejected", reason: v.reason }));
    return NextResponse.json({ error: "Invalid signature" }, { status: 401 });
  }

  let body: { type?: string; created_at?: string; data?: { email_id?: string } };
  try {
    body = JSON.parse(raw);
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }

  const event = (body.type ?? "").trim();
  const providerId = (body.data?.email_id ?? "").trim();
  if (!event || !providerId) {
    // Acknowledged, not retried: a shape we do not understand will not start
    // making sense on the third delivery.
    console.warn(JSON.stringify({ tag: "resend_webhook_unhandled", event, hasId: !!providerId }));
    return NextResponse.json({ ok: true, applied: false });
  }

  const applied = await applyEmailEvent(providerId, event, body.created_at);

  // 200 either way. `applied: false` means the id belongs to mail this
  // deployment never sent — worth seeing in a log, never worth a retry storm.
  return NextResponse.json({ ok: true, applied });
}

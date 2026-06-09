import { NextResponse } from "next/server";
import crypto from "crypto";
import { updateLogByMessageId } from "@/lib/store";

// GET — Meta webhook verification handshake.
export async function GET(req: Request) {
  const url = new URL(req.url);
  const mode = url.searchParams.get("hub.mode");
  const token = url.searchParams.get("hub.verify_token");
  const challenge = url.searchParams.get("hub.challenge");
  if (mode === "subscribe" && token === process.env.META_WA_WEBHOOK_VERIFY_TOKEN) {
    return new NextResponse(challenge ?? "", { status: 200 });
  }
  return new NextResponse("Forbidden", { status: 403 });
}

// POST — delivery/read status updates. Verifies the X-Hub-Signature-256.
export async function POST(req: Request) {
  const raw = await req.text();
  const sig = req.headers.get("x-hub-signature-256") ?? "";
  const secret = process.env.META_WA_WEBHOOK_SECRET;
  if (secret) {
    const expected = "sha256=" + crypto.createHmac("sha256", secret).update(raw).digest("hex");
    const a = Buffer.from(sig), b = Buffer.from(expected);
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
      return new NextResponse("Invalid signature", { status: 401 });
    }
  }

  try {
    const body = JSON.parse(raw);
    for (const entry of body.entry ?? []) {
      for (const change of entry.changes ?? []) {
        for (const status of change.value?.statuses ?? []) {
          const id = status.id as string;
          const at = status.timestamp ? new Date(Number(status.timestamp) * 1000).toISOString() : new Date().toISOString();
          if (status.status === "delivered") await updateLogByMessageId(id, "delivered", at);
          else if (status.status === "read") await updateLogByMessageId(id, "read", at);
        }
      }
    }
  } catch (err) {
    console.error("[webhook] parse error:", err);
  }
  return NextResponse.json({ received: true });
}

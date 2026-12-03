import { NextResponse } from "next/server";
import QRCode from "qrcode";
import { verifyPendingTicket } from "@/lib/auth";
import { beginEnrolment } from "@/lib/twofactor";
import { scoped } from "@/lib/routescope";
import { errorBody } from "@/lib/plainerror";

// Hands back a fresh secret to put in an authenticator app. Reachable only with
// an "enrol" ticket — i.e. the password has already been proven in this same
// sign-in attempt — so nobody can mint a secret for an account they cannot
// already log into.
export const POST = scoped(async (req: Request) => {
  let body: { ticket?: string };
  try { body = await req.json(); } catch { return NextResponse.json({ error: "Invalid JSON" }, { status: 400 }); }

  const pending = await verifyPendingTicket(body.ticket);
  if (!pending || pending.stage !== "enrol") {
    return NextResponse.json({ error: "This sign-in attempt expired. Start again." }, { status: 401 });
  }

  try {
    const { secret, uri } = await beginEnrolment(pending.email);
    // Rendered server-side so the secret never has to be handed to a client
    // library, and works with no network access from the browser.
    const qr = await QRCode.toDataURL(uri, { margin: 1, width: 240 });
    return NextResponse.json({ secret, uri, qr });
  } catch (err) {
    return NextResponse.json({ ...errorBody(err instanceof Error ? err.message : "Could not start setup") }, { status: 400 });
  }
});

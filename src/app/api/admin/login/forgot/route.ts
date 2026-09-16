import { NextResponse } from "next/server";
import { loginThrottle, recordLoginFailure } from "@/lib/loginthrottle";
import { sendResetCode } from "@/lib/recovery";

export const dynamic = "force-dynamic";

// Ask for a reset code. Public, and deliberately uninformative.
//
// Every path out of here returns the same body: no such account, no recovery
// number, an unverified one, the owner account (whose password is in the
// environment and cannot be reset), or a code genuinely on its way. Anything
// that distinguished them would turn this into a way to find out who has an
// account here — and, worse, who has recovery switched on and is therefore
// worth targeting.
export async function POST(req: Request) {
  let body: { email?: string };
  try { body = await req.json(); } catch { return NextResponse.json({ error: "Invalid JSON" }, { status: 400 }); }
  const email = (body.email ?? "").trim().toLowerCase();

  // Keyed on the email, not the client IP: loginKey() derives from
  // X-Forwarded-For, which a caller sets freely, so an IP-based limit here
  // would not stop anyone walking a list of addresses. The per-phone cooldown
  // and daily cap inside issueOtp still bound how many messages one person's
  // handset can actually receive.
  const key = `forgot:${email}`;
  const gate = await loginThrottle(key);
  // Even being rate-limited is reported as success, or the 429 itself would
  // tell an attacker which addresses are real.
  if (gate.allowed && email) {
    await recordLoginFailure(key);
    await sendResetCode(email).catch(() => undefined);
  }

  return NextResponse.json({
    sent: true,
    message: "If that account has a verified recovery number, a code is on its way to it on WhatsApp.",
  });
}

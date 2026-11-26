import { NextResponse } from "next/server";
import { loginThrottle, recordLoginFailure } from "@/lib/loginthrottle";
import { sendResetCode } from "@/lib/recovery";
import { sendResetEmail } from "@/lib/passwordreset";
import { scoped } from "@/lib/routescope";

export const dynamic = "force-dynamic";

// Ask for a reset code. Public, and deliberately uninformative.
//
// Every path out of here returns the same body: no such account, no recovery
// number, an unverified one, the owner account (whose password is in the
// environment and cannot be reset), or a code genuinely on its way. Anything
// that distinguished them would turn this into a way to find out who has an
// account here — and, worse, who has recovery switched on and is therefore
// worth targeting.
export const POST = scoped(async (req: Request) => {
  let body: { identifier?: string };
  try { body = await req.json(); } catch { return NextResponse.json({ error: "Invalid JSON" }, { status: 400 }); }
  // Either the sign-in email or the WhatsApp number itself. Which one it is
  // only matters to the lookup — the answer is identical from out here.
  const identifier = (body.identifier ?? "").trim().toLowerCase();

  // Keyed on what was typed, not the client IP: loginKey() derives from
  // X-Forwarded-For, which a caller sets freely, so an IP-based limit here
  // would not stop anyone walking a list of addresses or numbers. The per-phone
  // cooldown and daily cap inside issueOtp still bound how many messages one
  // person's handset can actually receive.
  const key = `forgot:${identifier.replace(/[^a-z0-9@.]/g, "")}`;
  const gate = await loginThrottle(key);
  // Even being rate-limited is reported as success, or the 429 itself would
  // tell an attacker which addresses are real.
  if (gate.allowed && identifier) {
    await recordLoginFailure(key);
    // WhatsApp first. An account with no recovery number gets a reset link
    // at its sign-in address instead — only if that address was confirmed
    // (lib/passwordreset.ts says why). Before this, such an account was told
    // a code was coming and nothing was ever sent.
    const via = await sendResetCode(identifier).catch(() => "none" as const);
    if (via === "none" && identifier.includes("@")) await sendResetEmail(identifier);
  }

  return NextResponse.json({
    sent: true,
    message: "If that matches an account, we've sent a code to its WhatsApp recovery number, or a reset link to its email if it has no number.",
  });
});

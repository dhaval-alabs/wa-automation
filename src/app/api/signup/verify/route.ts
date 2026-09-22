import { NextResponse } from "next/server";
import { emailFromToken, markVerified } from "@/lib/emailverify";
import { rateLimit, clientIp } from "@/lib/ratelimit";

export const dynamic = "force-dynamic";

// GET /api/signup/verify?token=… — the link from the confirmation email.
//
// Public and unauthenticated by necessity: the whole point is that it works
// from a mail client, on a device that has never signed in. What makes that
// safe is that the token proves one thing and grants nothing — it sets
// email_verified_at for one address and issues no session. Somebody who steals
// the link can confirm an address they already had the email for, and that is
// the entire blast radius.
//
// Deliberately NOT tenant-scoped: wa_users.email is the global login identity,
// the click carries no session, and there is no tenant to confine it to.
//
// Rate limited because verifying a signature is the expensive part of a
// request that otherwise does nothing, and this is a public endpoint.
export async function GET(req: Request) {
  const gate = await rateLimit(`signup:verify:${clientIp(req)}`, { limit: 30, windowSec: 300 });
  if (!gate.allowed) {
    return NextResponse.json(
      { error: "Too many attempts." },
      { status: 429, headers: { "Retry-After": String(gate.retryAfterSec) } },
    );
  }

  const token = new URL(req.url).searchParams.get("token") ?? "";
  const email = await emailFromToken(token);
  if (!email) {
    // Expired, tampered with, or signed for another purpose — one answer for
    // all three, and none of them reveal whether the address exists.
    return NextResponse.redirect(new URL("/login?verified=invalid", req.url), 303);
  }

  try {
    await markVerified(email);
  } catch {
    return NextResponse.redirect(new URL("/login?verified=error", req.url), 303);
  }
  // Already-verified and just-verified land in the same place on purpose:
  // following an old link twice is not an error worth explaining to somebody
  // who has done nothing wrong.
  return NextResponse.redirect(new URL("/login?verified=1", req.url), 303);
}

import { NextResponse } from "next/server";
import { OTP_EXPIRY_MINUTES } from "@/lib/otp";
import { sendAccountCode } from "@/lib/accountcodes";
import { signupOpen, validate, emailTaken, SignupError } from "@/lib/signup";
import { otherBusinessesAllowed, BUSINESS_UNAVAILABLE_MESSAGE } from "@/lib/tenantcontext";
import { loginThrottle, recordLoginFailure, recentAttempts } from "@/lib/loginthrottle";
import { errorBody } from "@/lib/plainerror";

export const dynamic = "force-dynamic";

// Step 1 of signup: prove the WhatsApp number.
//
// Public and unauthenticated, which is the whole point and also the risk. Three
// things hold it down:
//
//   • the MINDBIRD_SIGNUP flag, so it does not exist until switched on
//   • the OTP service's own per-phone cooldown, daily cap and expiry
//   • an IP throttle here, because the per-phone limits do nothing against
//     somebody walking through a list of numbers
//
// The form is validated BEFORE a code is sent. Sending a WhatsApp message and
// then telling the person their password is too short spends money to deliver
// a worse experience.

// Codes sent per hour across every address. One address is held to five per
// fifteen minutes by loginThrottle; this is the ceiling for a run spread over
// many addresses (audit WABA-002). Real signups are a handful an hour.
const GLOBAL_PER_HOUR = Math.max(1, parseInt(process.env.SIGNUP_CODES_PER_HOUR ?? "60", 10) || 60);

function clientKey(req: Request): string {
  const ip = (req.headers.get("x-forwarded-for") ?? "").split(",")[0].trim()
    || req.headers.get("x-real-ip") || "unknown";
  return `signup:${ip}`;
}

export async function POST(req: Request) {
  if (!signupOpen()) return NextResponse.json({ error: "Signup is closed at the moment" }, { status: 403 });
  // Every signup creates a business other than the company, and with business
  // separation switched off on this deployment no such business may operate
  // (tenantcontext.ts otherBusinessesAllowed). Refused before a code is sent
  // or anything is created.
  if (!otherBusinessesAllowed()) return NextResponse.json({ error: BUSINESS_UNAVAILABLE_MESSAGE }, { status: 403 });

  const key = clientKey(req);
  // Fails closed: every attempt here can send a paid WhatsApp message.
  const gate = await loginThrottle(key, { failClosed: true });
  if (!gate.allowed) {
    return NextResponse.json(
      { error: `Too many attempts. Try again in ${gate.retryAfterSec ?? 60}s.` },
      { status: 429 },
    );
  }
  const lastHour = await recentAttempts("signup:", 60).catch(() => Number.POSITIVE_INFINITY);
  if (lastHour >= GLOBAL_PER_HOUR) {
    console.warn(JSON.stringify({ tag: "signup_global_ceiling", lastHour: Number.isFinite(lastHour) ? lastHour : "unreadable" }));
    return NextResponse.json({ error: "Too many sign-ups right now. Try again in a few minutes." }, { status: 429 });
  }

  let body: Record<string, string>;
  try { body = await req.json(); } catch { return NextResponse.json({ error: "Invalid JSON" }, { status: 400 }); }

  const bad = validate(body);
  if (bad) return NextResponse.json({ ...errorBody(bad.message), field: bad.field }, { status: 400 });

  const phone = (body.phone ?? "").replace(/\D/g, "");
  if (phone.length < 8 || phone.length > 15) {
    return NextResponse.json({ error: "Enter a WhatsApp number with its country code", field: "phone" }, { status: 400 });
  }

  // Checked now as well as at the end: finding out the email is taken AFTER
  // typing a code from a WhatsApp message is a poor way to learn it.
  try {
    if (await emailTaken(body.email)) {
      // Counts as an attempt, so the answer cannot be farmed for a list of
      // addresses (audit WABA-016).
      await recordLoginFailure(key);
      return NextResponse.json(
        { error: "That email already has an account here — sign in instead", field: "email" },
        { status: 409 },
      );
    }
  } catch (e) {
    const status = e instanceof SignupError ? e.status : 503;
    return NextResponse.json({ ...errorBody(e instanceof Error ? e.message : "Try again") }, { status });
  }

  // From the platform's own number, not AnalytixLabs' (accountcodes.ts).
  // Every send counts against the address, success or not. Counting only
  // failures let one address send a code to every number on a list (audit
  // WABA-002); a failed send is also a free probe of how we respond.
  const sent = await sendAccountCode(phone);
  await recordLoginFailure(key);
  if (sent.error) {
    return NextResponse.json({ ...errorBody(sent.error), field: "phone" }, { status: sent.status ?? 400 });
  }

  return NextResponse.json({ sent: true, expiresInMinutes: OTP_EXPIRY_MINUTES });
}

export const maxDuration = 15;
import { NextResponse } from "next/server";
import { issueOtp, otpAuthed, otpSecret, OTP_EXPIRY_MINUTES } from "@/lib/otp";

export const dynamic = "force-dynamic";

// POST { phone } — generate a fresh 4-digit code and deliver it as a Meta
// AUTHENTICATION template from the configured OTP number. The code is never
// echoed back; your backend verifies it later via /api/otp/verify.
// Auth: header `x-otp-secret: <OTP_API_SECRET>`.
export async function POST(req: Request) {
  if (!otpSecret()) return NextResponse.json({ error: "OTP service not configured (OTP_API_SECRET unset)" }, { status: 503 });
  if (!otpAuthed(req)) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  let body: { phone?: string };
  try { body = await req.json(); } catch { return NextResponse.json({ error: "Invalid JSON" }, { status: 400 }); }
  if (!body.phone) return NextResponse.json({ error: "phone required" }, { status: 400 });

  const r = await issueOtp(body.phone);
  if (r.error) {
    return NextResponse.json(
      { error: r.error, ...(r.retryAfterSeconds ? { retryAfterSeconds: r.retryAfterSeconds } : {}) },
      { status: r.status ?? 500, ...(r.retryAfterSeconds ? { headers: { "Retry-After": String(r.retryAfterSeconds) } } : {}) },
    );
  }
  return NextResponse.json({ success: true, expiresInMinutes: OTP_EXPIRY_MINUTES });
}

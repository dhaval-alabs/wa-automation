export const maxDuration = 15;
import { NextResponse } from "next/server";
import { issueOtp, otpPepper, OTP_NOT_READY, OTP_EXPIRY_MINUTES } from "@/lib/otp";
import { keyScoped } from "@/lib/routescope";

export const dynamic = "force-dynamic";

// POST { phone, area?, channelId? } — generate a fresh 4-digit code and deliver
// it as a Meta AUTHENTICATION template. `area` routes to that area's number
// (Settings → OTP service); omit it to use the default number. `channelId` pins
// a specific number directly. The code is never echoed back; your backend
// verifies it later via /api/otp/verify.
// Auth: the business's own OTP key, `Authorization: Bearer mb_live_…` (Settings → OTP).
// The platform's website may still send `x-otp-secret` (apikeys.ts envAllows).
export const POST = keyScoped("otp", async (req: Request) => {
  if (!otpPepper()) return NextResponse.json({ error: OTP_NOT_READY }, { status: 503 });

  let body: { phone?: string; area?: string; channelId?: string };
  try { body = await req.json(); } catch { return NextResponse.json({ error: "Invalid JSON" }, { status: 400 }); }
  if (!body.phone) return NextResponse.json({ error: "phone required" }, { status: 400 });

  const r = await issueOtp(body.phone, { area: body.area, channelId: body.channelId });
  if (r.error) {
    return NextResponse.json(
      { error: r.error, ...(r.retryAfterSeconds ? { retryAfterSeconds: r.retryAfterSeconds } : {}) },
      { status: r.status ?? 500, ...(r.retryAfterSeconds ? { headers: { "Retry-After": String(r.retryAfterSeconds) } } : {}) },
    );
  }
  return NextResponse.json({ success: true, expiresInMinutes: OTP_EXPIRY_MINUTES });
});

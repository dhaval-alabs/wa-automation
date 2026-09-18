export const maxDuration = 15;
import { NextResponse } from "next/server";
import { verifyOtp, otpAuthed, otpSecret } from "@/lib/otp";
import { companyScoped } from "@/lib/routescope";

export const dynamic = "force-dynamic";

// POST { phone, code } — check a code the user typed on your site. Codes are
// single-use; 5 wrong guesses invalidate the active code.
// Always 200 with { valid: boolean, reason? } so integrators branch on `valid`.
// Auth: header `x-otp-secret: <OTP_API_SECRET>`.
export const POST = companyScoped(async (req: Request) => {
  if (!otpSecret()) return NextResponse.json({ error: "OTP service not configured (OTP_API_SECRET unset)" }, { status: 503 });
  if (!otpAuthed(req)) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  let body: { phone?: string; code?: string };
  try { body = await req.json(); } catch { return NextResponse.json({ error: "Invalid JSON" }, { status: 400 }); }
  if (!body.phone || !body.code) return NextResponse.json({ error: "phone and code required" }, { status: 400 });

  return NextResponse.json(await verifyOtp(body.phone, body.code));
});

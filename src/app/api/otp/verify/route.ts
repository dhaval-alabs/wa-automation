export const maxDuration = 15;
import { NextResponse } from "next/server";
import { verifyOtp, otpPepper, OTP_NOT_READY } from "@/lib/otp";
import { keyScoped } from "@/lib/routescope";

export const dynamic = "force-dynamic";

// POST { phone, code } — check a code the user typed on your site. Codes are
// single-use; 5 wrong guesses invalidate the active code.
// Always 200 with { valid: boolean, reason? } so integrators branch on `valid`.
// Auth: the business's own OTP key, `Authorization: Bearer mb_live_…` (Settings → OTP).
// The platform's website may still send `x-otp-secret` (apikeys.ts envAllows).
export const POST = keyScoped("otp", async (req: Request) => {
  if (!otpPepper()) return NextResponse.json({ error: OTP_NOT_READY }, { status: 503 });

  let body: { phone?: string; code?: string };
  try { body = await req.json(); } catch { return NextResponse.json({ error: "Invalid JSON" }, { status: 400 }); }
  if (!body.phone || !body.code) return NextResponse.json({ error: "phone and code required" }, { status: 400 });

  return NextResponse.json(await verifyOtp(body.phone, body.code));
});

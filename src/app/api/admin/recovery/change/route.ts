import { NextResponse } from "next/server";
import { currentUser } from "@/lib/auth";
import { logActivity } from "@/lib/team";
import { confirmNumberChange, startNumberChange } from "@/lib/recovery";
import { confirmPassword, PASSWORD_THROTTLED, PASSWORD_WRONG } from "@/lib/reauth";
import { scoped } from "@/lib/routescope";
import { errorBody } from "@/lib/plainerror";

export const dynamic = "force-dynamic";

// Change your own CONFIRMED recovery number (9 Dec 2026). Anyone may, with
// their password: an open session alone must not be able to point resets at
// another phone (reauth.ts). The confirmed number stays in charge until the
// new handset answers a code (recovery.ts).
//
// POST { step: "send", phone, password } → { ticket }
// POST { step: "confirm", ticket, code }
export const POST = scoped(async (req: Request) => {
  const user = await currentUser();
  if (!user) return NextResponse.json({ error: "Sign in first" }, { status: 401 });
  let body: { step?: string; phone?: string; password?: string; ticket?: string; code?: string };
  try { body = await req.json(); } catch { return NextResponse.json({ error: "Invalid JSON" }, { status: 400 }); }

  if (body.step === "send") {
    const pw = await confirmPassword(user, body.password ?? "");
    if (pw === "throttled") return NextResponse.json({ error: PASSWORD_THROTTLED }, { status: 429 });
    if (pw === "bad") return NextResponse.json({ error: PASSWORD_WRONG }, { status: 401 });
    const r = await startNumberChange(user.email, body.phone ?? "");
    if (!r.ok) return NextResponse.json(errorBody(r.error), { status: r.status ?? 400 });
    return NextResponse.json({ sent: true, ticket: r.ticket });
  }

  if (body.step === "confirm") {
    try {
      if (!(await confirmNumberChange(user.email, body.ticket ?? "", body.code ?? ""))) {
        return NextResponse.json({ error: "That code is not right, or it has expired." }, { status: 400 });
      }
    } catch (err) {
      return NextResponse.json(errorBody(err), { status: 409 });
    }
    logActivity(user, "auth.recovery.changed", "changed their recovery number");
    return NextResponse.json({ success: true });
  }

  return NextResponse.json({ error: "Unknown step" }, { status: 400 });
});

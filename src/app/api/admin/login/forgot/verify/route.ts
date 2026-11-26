import { NextResponse } from "next/server";
import { logActivity } from "@/lib/team";
import { MIN_PASSWORD_LENGTH, resetPassword, resolveAccount } from "@/lib/recovery";
import { resetWithEmailCode } from "@/lib/passwordreset";
import { scoped } from "@/lib/routescope";

export const dynamic = "force-dynamic";

// Spend the code, set the new password — and stop there.
//
// No session cookie is issued. The person still signs in afterwards and still
// owes their second factor, so holding the recovery phone is not by itself a
// way into the portal. Making this endpoint log somebody in would quietly undo
// both the 2FA and the passkey work: a SIM swap, a stolen handset or a
// WhatsApp account takeover would become full access.
export const POST = scoped(async (req: Request) => {
  let body: { identifier?: string; code?: string; password?: string };
  try { body = await req.json(); } catch { return NextResponse.json({ error: "Invalid JSON" }, { status: 400 }); }

  const identifier = (body.identifier ?? "").trim();
  let outcome: string = await resetPassword(identifier, body.code ?? "", body.password ?? "");
  let via = "a WhatsApp code";
  // No WhatsApp recovery number on this account: its code went by email
  // (lib/passwordreset.ts). Only then — an account WITH a number never got an
  // emailed code, so trying it would just spend a guess for nothing.
  let emailed: string | undefined;
  if (outcome === "no-account" && identifier.includes("@")) {
    const r = await resetWithEmailCode(identifier, body.code ?? "", body.password ?? "");
    outcome = r.outcome === "bad-code" ? "no-account" : r.outcome;
    emailed = r.email; via = "an emailed code";
  }

  if (outcome === "weak-password") {
    return NextResponse.json({ error: `Use at least ${MIN_PASSWORD_LENGTH} characters.` }, { status: 400 });
  }
  // "no-account" and "bad-code" answer identically: distinguishing them would
  // confirm which addresses exist to anyone holding a wrong code.
  if (outcome !== "ok") {
    return NextResponse.json({ error: "That code is not right, or it has expired." }, { status: 400 });
  }

  // Logged against the ACCOUNT, not against whatever was typed, so the audit
  // trail reads the same whether they identified by email or by number.
  const account = emailed ?? await resolveAccount(identifier).catch(() => null);
  logActivity({ email: account ?? identifier.toLowerCase() }, "auth.password.reset", `reset their password with ${via}`);
  return NextResponse.json({
    success: true,
    message: "Password changed. Sign in with it — you will still be asked for your code or passkey.",
  });
});

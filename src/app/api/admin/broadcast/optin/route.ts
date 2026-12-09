// Opt-in for a list uploaded or pasted on the Broadcast screen.
//
//   { action: "check", phones }                         → { total, noConsent }
//   { action: "record", recipients, reason, evidence? } → { success, recorded, people }
//
// check: any signed-in sender (the Broadcast screen is every role's), so the
// screen can warn BEFORE sending that a promotional message will skip people.
// record: admins only — it decides who may receive Marketing messages — with a
// stated reason of at least 10 characters, as Record opt-in on a batch.
import { NextResponse } from "next/server";
import { scoped } from "@/lib/routescope";
import { requireAdmin, requireRoleAdmin, currentUser } from "@/lib/auth";
import { consentMissing } from "@/lib/audience";
import { recordUploadConsent } from "@/lib/uploadconsent";
import { logActivity } from "@/lib/team";
import { errorBody } from "@/lib/plainerror";

export const dynamic = "force-dynamic";
export const maxDuration = 300;
const MAX = 20_000;

export const POST = scoped(async (req: Request) => {
  if (!(await requireAdmin())) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  let body: { action?: string; phones?: unknown; recipients?: unknown; reason?: unknown; evidence?: unknown };
  try { body = await req.json(); } catch { return NextResponse.json({ error: "Invalid JSON" }, { status: 400 }); }

  if (body.action === "check") {
    const phones = Array.isArray(body.phones) ? body.phones.filter((p): p is string => typeof p === "string").slice(0, MAX) : [];
    try {
      const missing = await consentMissing(phones);
      return NextResponse.json({ total: phones.length, noConsent: missing.size });
    } catch {
      return NextResponse.json({ total: phones.length, noConsent: null });
    }
  }

  if (body.action === "record") {
    if (!(await requireRoleAdmin())) return NextResponse.json({ error: "Only an admin can record opt-ins." }, { status: 403 });
    const reason = typeof body.reason === "string" ? body.reason.trim() : "";
    if (reason.length < 10) return NextResponse.json({ error: "Say how these people agreed to hear from you (at least 10 characters)." }, { status: 400 });
    const recipients = (Array.isArray(body.recipients) ? body.recipients : [])
      .filter((r): r is { phone: string; name?: string } => !!r && typeof (r as { phone?: unknown }).phone === "string")
      .map(r => ({ phone: r.phone, name: typeof r.name === "string" ? r.name : "" }));
    if (!recipients.length) return NextResponse.json({ error: "No numbers to record an opt-in for." }, { status: 400 });
    if (recipients.length > MAX) return NextResponse.json({ error: `At most ${MAX.toLocaleString("en-IN")} people at a time.` }, { status: 400 });
    const evidence = typeof body.evidence === "string" ? body.evidence.trim().slice(0, 500) : "";
    const who = await currentUser();
    const actor = who?.name || who?.email || "admin";
    try {
      const { people, recorded } = await recordUploadConsent(recipients, { reason: reason.slice(0, 500), evidence, actor });
      logActivity(who, "broadcast.recordConsent", `${recorded} of ${recipients.length} uploaded: ${reason.slice(0, 120)}`);
      return NextResponse.json({ success: true, recorded, people });
    } catch (err) {
      return NextResponse.json({ ...errorBody(err instanceof Error ? err.message : "Could not record the opt-in.") }, { status: 500 });
    }
  }

  return NextResponse.json({ error: "action must be check or record" }, { status: 400 });
});

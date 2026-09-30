import { NextResponse } from "next/server";
import { requireRoleAdmin, currentUser } from "@/lib/auth";
import { getSequence, getSequenceSteps, enroll, drainSequences } from "@/lib/sequences";
import { logActivity } from "@/lib/team";
import { errorMessage } from "@/lib/errors";
import { scoped } from "@/lib/routescope";

export const maxDuration = 60;
export const dynamic = "force-dynamic";

// POST { sequenceId, phone } — enroll one number into a sequence right now, then
// immediately process due steps so a 0-minute first step fires on the spot. The
// enrollment row (and any send error) shows up in the monitor. Admin only.
export const POST = scoped(async (req: Request) => {
  if (!(await requireRoleAdmin())) return NextResponse.json({ error: "Admins only" }, { status: 403 });
  let body: { sequenceId?: string; phone?: string };
  try { body = await req.json(); } catch { return NextResponse.json({ error: "Invalid JSON" }, { status: 400 }); }
  const sequenceId = (body.sequenceId || "").trim();
  if (!sequenceId) return NextResponse.json({ error: "Pick a sequence" }, { status: 400 });
  const rawPhone = (body.phone || "").trim();
  if (!rawPhone) return NextResponse.json({ error: "Enter a phone number / IG id to test with" }, { status: 400 });

  try {
    const seq = await getSequence(sequenceId);
    if (!seq) return NextResponse.json({ error: "Sequence not found" }, { status: 404 });
    if (!seq.active) return NextResponse.json({ error: "This sequence is OFF — turn it on first" }, { status: 400 });
    const steps = await getSequenceSteps(sequenceId);
    if (!steps.length) return NextResponse.json({ error: "Add at least one step before testing" }, { status: 400 });

    // Validate the recipient for the sequence's platform so we never enrol an
    // empty / unreachable target (an IG @handle is NOT a valid messaging id).
    let phone: string;
    if (seq.platform === "instagram") {
      phone = rawPhone.replace(/^@/, "").trim();
      if (!/^\d{3,}$/.test(phone)) {
        return NextResponse.json({ error: "Instagram needs the contact's IGSID (a numeric id), not a username. Pick an Instagram contact from the list — it only has people who've DMed your IG." }, { status: 400 });
      }
    } else {
      phone = rawPhone.replace(/\D/g, "");
      if (phone.length < 8) {
        return NextResponse.json({ error: "Enter a valid WhatsApp number in digits, with country code (e.g. 9198…)." }, { status: 400 });
      }
    }
    await enroll(sequenceId, { phone, platform: seq.platform, restart: true });
    // Fire any step that's already due (delay 0). Later steps wait for the cron.
    const processed = await drainSequences(50);

    logActivity(await currentUser(), "sequence.test", `${seq.name} → ${phone}`);
    return NextResponse.json({
      success: true, processed,
      firstStepDelay: steps[0].delayMinutes,
      note: steps[0].delayMinutes > 0
        ? `Enrolled. First step sends in ${steps[0].delayMinutes} min (the cron will deliver it).`
        : "Enrolled and the first step was sent now. Check the contact + the monitor below.",
    });
  } catch (err) {
    return NextResponse.json({ error: errorMessage(err) }, { status: 500 });
  }
});

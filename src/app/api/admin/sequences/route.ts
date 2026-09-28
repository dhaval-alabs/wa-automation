import { NextResponse } from "next/server";
import { requireRoleAdmin, currentUser } from "@/lib/auth";
import { listSequences, getSequenceSteps, createSequence, updateSequence, deleteSequence, setSequenceSteps, type SequenceTriggerKind, type SequenceStepAction } from "@/lib/sequences";
import { logActivity } from "@/lib/team";
import { errorMessage } from "@/lib/errors";
import { isLane, isAidaStage } from "@/lib/lanes";
import { scoped } from "@/lib/routescope";

export const dynamic = "force-dynamic";

// GET — all sequences with their steps.
export const GET = scoped(async () => {
  if (!(await requireRoleAdmin())) return NextResponse.json({ error: "Admins only" }, { status: 403 });
  try {
    const seqs = await listSequences();
    const withSteps = await Promise.all(seqs.map(async s => ({ ...s, steps: await getSequenceSteps(s.id) })));
    return NextResponse.json({ sequences: withSteps });
  } catch (err) {
    return NextResponse.json({ sequences: [], error: errorMessage(err) });
  }
});

// POST — create/update a sequence + its steps.
export const POST = scoped(async (req: Request) => {
  if (!(await requireRoleAdmin())) return NextResponse.json({ error: "Admins only" }, { status: 403 });
  let body: { id?: string; name?: string; platform?: "whatsapp" | "instagram"; triggerKind?: SequenceTriggerKind; triggerValue?: string | null; channelId?: string | null; active?: boolean; team?: string | null; aidaStage?: string | null; steps?: { delayMinutes: number; action: SequenceStepAction }[] };
  try { body = await req.json(); } catch { return NextResponse.json({ error: "Invalid JSON" }, { status: 400 }); }
  if (!body.name?.trim()) return NextResponse.json({ error: "Name is required" }, { status: 400 });
  // Narrowed, not cast. These arrive from a form and end up in a CHECK
  // constraint; an unrecognised value would fail the insert with a Postgres
  // error rather than "that is not a lane".
  const team = isLane(body.team) ? body.team : null;
  const aidaStage = isAidaStage(body.aidaStage) ? body.aidaStage : null;
  try {
    let id = body.id;
    if (id) {
      await updateSequence(id, { name: body.name, platform: body.platform, triggerKind: body.triggerKind, triggerValue: body.triggerValue ?? null, channelId: body.channelId ?? null, active: body.active, team, aidaStage });
    } else {
      const seq = await createSequence({ name: body.name, platform: body.platform, triggerKind: body.triggerKind, triggerValue: body.triggerValue ?? null, channelId: body.channelId ?? null, team, aidaStage });
      id = seq.id;
    }
    if (Array.isArray(body.steps)) await setSequenceSteps(id!, body.steps);
    logActivity(await currentUser(), "sequence.save", body.name);
    return NextResponse.json({ success: true, id });
  } catch (err) {
    return NextResponse.json({ error: `${errorMessage(err)} — make sure migration 0020 is applied` }, { status: 500 });
  }
});

export const DELETE = scoped(async (req: Request) => {
  if (!(await requireRoleAdmin())) return NextResponse.json({ error: "Admins only" }, { status: 403 });
  let body: { id?: string };
  try { body = await req.json(); } catch { return NextResponse.json({ error: "Invalid JSON" }, { status: 400 }); }
  if (!body.id) return NextResponse.json({ error: "id required" }, { status: 400 });
  try { await deleteSequence(body.id); return NextResponse.json({ success: true }); }
  catch (err) { return NextResponse.json({ error: errorMessage(err) }, { status: 500 }); }
});

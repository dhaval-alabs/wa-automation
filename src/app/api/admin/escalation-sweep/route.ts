import { NextResponse } from "next/server";
import { requireRoleAdmin, currentUser } from "@/lib/auth";
import { escalationSweepStatus, setEscalationSweep, drainEscalationSweep } from "@/lib/escalations";
import { logActivity } from "@/lib/team";
import { errorMessage } from "@/lib/errors";
import { scoped } from "@/lib/routescope";

export const dynamic = "force-dynamic";

// GET — current config + last run + how many chats would be reset right now.
export const GET = scoped(async () => {
  try {
    return NextResponse.json(await escalationSweepStatus());
  } catch (err) {
    return NextResponse.json({ error: errorMessage(err) }, { status: 500 });
  }
});

// POST { enabled?, staleAfterDays?, everyDays? }  → save config
// POST { runNow: true }                            → sweep immediately
export const POST = scoped(async (req: Request) => {
  if (!(await requireRoleAdmin())) return NextResponse.json({ error: "Admins only" }, { status: 403 });
  let body: { enabled?: boolean; staleAfterDays?: number; everyDays?: number; runNow?: boolean };
  try { body = await req.json(); } catch { return NextResponse.json({ error: "Invalid JSON" }, { status: 400 }); }

  try {
    if (body.runNow) {
      // Deliberate human action, so it ignores both the interval and the
      // enabled flag — useful for clearing a backlog once before switching the
      // schedule on.
      const r = await drainEscalationSweep({ force: true });
      logActivity(await currentUser(), "inbox.escalation_sweep.manual", `reset ${r.reset} chat(s)`);
      return NextResponse.json({ ...r, status: await escalationSweepStatus() });
    }
    await setEscalationSweep(body);
    const status = await escalationSweepStatus();
    logActivity(await currentUser(), "settings.escalation_sweep",
      `${status.enabled ? "on" : "off"} · reset after ${status.staleAfterDays}d · every ${status.everyDays}d`);
    return NextResponse.json(status);
  } catch (err) {
    return NextResponse.json({ error: errorMessage(err) }, { status: 500 });
  }
});

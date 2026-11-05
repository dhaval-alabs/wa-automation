import { NextResponse } from "next/server";
import { requireRoleAdmin, currentUser } from "@/lib/auth";
import { botResumeStatus, setBotResume, drainBotResume } from "@/lib/botresume";
import { logActivity } from "@/lib/team";
import { errorMessage } from "@/lib/errors";
import { scoped } from "@/lib/routescope";

export const dynamic = "force-dynamic";

// Turning a chat's bot back on after the team goes quiet (lib/botresume.ts).

// GET: the setting, how many chats have the bot off, and how many would come back now.
export const GET = scoped(async () => {
  try { return NextResponse.json(await botResumeStatus()); }
  catch (err) { return NextResponse.json({ error: errorMessage(err) }, { status: 500 }); }
});

// POST { enabled?, afterHours? } saves; POST { runNow: true } runs a pass now.
export const POST = scoped(async (req: Request) => {
  if (!(await requireRoleAdmin())) return NextResponse.json({ error: "Admins only" }, { status: 403 });
  let body: { enabled?: boolean; afterHours?: number; runNow?: boolean };
  try { body = await req.json(); } catch { return NextResponse.json({ error: "Invalid JSON" }, { status: 400 }); }
  try {
    if (body.runNow) {
      const r = await drainBotResume();
      logActivity(await currentUser(), "inbox.bot_auto_resume.manual", `bot back on in ${r.resumed} chat(s)`);
      return NextResponse.json({ ...r, status: await botResumeStatus() });
    }
    const saved = await setBotResume(body);
    logActivity(await currentUser(), "settings.bot_auto_resume", `${saved.enabled ? "on" : "off"} · after ${saved.afterHours}h`);
    return NextResponse.json(await botResumeStatus());
  } catch (err) {
    return NextResponse.json({ error: errorMessage(err) }, { status: 500 });
  }
});

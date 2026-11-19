import { featureGate } from "@/lib/featuregate";
import { NextResponse } from "next/server";
import { requireAdmin, requireRoleAdmin, currentUser } from "@/lib/auth";
import { getDigestConfig, setDigestConfig, digestRecipients, drainDailyDigest } from "@/lib/digest";
import { getSetting } from "@/lib/store";
import { mailProblem } from "@/lib/mail";
import { logActivity } from "@/lib/team";
import { errorMessage } from "@/lib/errors";
import { scoped } from "@/lib/routescope";

export const dynamic = "force-dynamic";
export const maxDuration = 60; // a send-now waits on the AI read and the mail provider

async function status() {
  const [cfg, recipients, lastDay] = await Promise.all([
    getDigestConfig(), digestRecipients(), getSetting<string>("daily_digest_last_day", ""),
  ]);
  return { ...cfg, recipients, lastDay: lastDay || null, mailProblem: mailProblem() };
}

// GET — config, who it goes to, when it last went, and whether mail can send at all.
export const GET = scoped(async () => {
  if (!(await requireAdmin())) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  try { return NextResponse.json(await status()); }
  catch (err) { return NextResponse.json({ error: errorMessage(err) }, { status: 500 }); }
});

// POST { enabled?, hour? } → save config
// POST { sendNow: true }   → send to the recipients now (does not count as today's digest)
export const POST = scoped(async (req: Request) => {
  if (!(await requireRoleAdmin())) return NextResponse.json({ error: "Admins only" }, { status: 403 });
  // Plan gate (entitlements.ts): creating and changing need the plan; reading and deleting do not.
  { const gate = await featureGate("ai_assist"); if (gate) return gate; }
  let body: { enabled?: boolean; hour?: number; sendNow?: boolean };
  try { body = await req.json(); } catch { return NextResponse.json({ error: "Invalid JSON" }, { status: 400 }); }
  try {
    if (body.sendNow) {
      const r = await drainDailyDigest({ force: true });
      logActivity(await currentUser(), "settings.daily_digest.send_now", `sent to ${r.sent}${r.reason ? ` — ${r.reason}` : ""}`);
      return NextResponse.json({ ...r, status: await status() });
    }
    const cfg = await setDigestConfig({ enabled: body.enabled, hour: body.hour });
    logActivity(await currentUser(), "settings.daily_digest", `${cfg.enabled ? "on" : "off"} · ${cfg.hour}:00`);
    return NextResponse.json(await status());
  } catch (err) {
    return NextResponse.json({ error: errorMessage(err) }, { status: 400 });
  }
});

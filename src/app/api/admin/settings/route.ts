import { NextResponse } from "next/server";
import { setSetting, getSetting } from "@/lib/store";
import { getWelcomeSetting, getAwaySetting, isAiEnabled, setAiEnabled, getFlowNudge, setFlowNudge, getFlowReminders, setFlowReminders, type WelcomeSetting, type AwaySetting, type FlowNudgeSetting, type FlowRemindersSetting } from "@/lib/messaging-settings";
import { currentUser, requireRoleAdmin } from "@/lib/auth";
import { logActivity } from "@/lib/team";
import { resetLsqPauseCache } from "@/lib/leadsquared";
import { scoped } from "@/lib/routescope";
import { errorBody } from "@/lib/plainerror";

export const dynamic = "force-dynamic";

// GET — messaging settings (AI master switch + welcome + away/working hours).
export const GET = scoped(async () => {
  try {
    const [welcome, away, aiEnabled, flowNudge, flowReminders, crmOwnerSync, crmPaused] = await Promise.all([getWelcomeSetting(), getAwaySetting(), isAiEnabled(), getFlowNudge(), getFlowReminders(), getSetting<boolean>("crm_owner_sync_enabled", false), getSetting<boolean>("lsq_paused", false)]);
    return NextResponse.json({ welcome, away, ai: { enabled: aiEnabled }, flowNudge, flowReminders, crmOwnerSync: { enabled: crmOwnerSync === true }, crmPaused: { enabled: crmPaused === true } });
  } catch (err) {
    return NextResponse.json(errorBody(err), { status: 500 });
  }
});

// POST — save settings. Body: { ai?: { enabled }, welcome?: {...}, away?: {...}, flowNudge?: {...}, flowReminders?: {...} }
export const POST = scoped(async (req: Request) => {
  if (!(await requireRoleAdmin())) return NextResponse.json({ error: "Only an admin can change this." }, { status: 403 });
  let body: { ai?: { enabled?: boolean }; welcome?: Partial<WelcomeSetting>; away?: Partial<AwaySetting>; flowNudge?: Partial<FlowNudgeSetting>; flowReminders?: Partial<FlowRemindersSetting>; crmOwnerSync?: { enabled?: boolean }; crmPaused?: { enabled?: boolean } };
  try { body = await req.json(); } catch { return NextResponse.json({ error: "Invalid JSON" }, { status: 400 }); }
  try {
    // Global AI switch — a deliberate human action (logged below), never automated.
    if (body.ai && typeof body.ai.enabled === "boolean") await setAiEnabled(body.ai.enabled);
    if (body.welcome) {
      const current = await getWelcomeSetting();
      await setSetting("welcome", { ...current, ...body.welcome, text: (body.welcome.text ?? current.text).slice(0, 1024) });
    }
    if (body.away) {
      const current = await getAwaySetting();
      const merged = { ...current, ...body.away, text: (body.away.text ?? current.text).slice(0, 1024) };
      merged.startHour = Math.min(23, Math.max(0, Math.round(merged.startHour)));
      merged.endHour = Math.min(24, Math.max(0, Math.round(merged.endHour)));
      await setSetting("away", merged);
    }
    if (body.flowNudge) {
      const current = await getFlowNudge();
      await setFlowNudge({
        enabled: typeof body.flowNudge.enabled === "boolean" ? body.flowNudge.enabled : current.enabled,
        variations: Array.isArray(body.flowNudge.variations) ? body.flowNudge.variations : current.variations,
      });
    }
    if (body.flowReminders) {
      const current = await getFlowReminders();
      await setFlowReminders({
        enabled: typeof body.flowReminders.enabled === "boolean" ? body.flowReminders.enabled : current.enabled,
        steps: Array.isArray(body.flowReminders.steps) ? body.flowReminders.steps : current.steps,
      });
    }
    // Following LeadSquared ownership MOVES conversations between numbers, so
    // it is off until somebody turns it on deliberately — and the flip is
    // logged like the AI master switch.
    if (body.crmOwnerSync && typeof body.crmOwnerSync.enabled === "boolean") await setSetting("crm_owner_sync_enabled", body.crmOwnerSync.enabled);
    // Pausing holds every automatic write to LeadSquared. Conversations keep
    // buffering and replay on resume, so this is reversible — but while it is on
    // the CRM is going stale, which is worth logging like the AI switch.
    if (body.crmPaused && typeof body.crmPaused.enabled === "boolean") { await setSetting("lsq_paused", body.crmPaused.enabled); resetLsqPauseCache(); }
    logActivity(await currentUser(), "settings.save", [body.ai && `AI replies ${body.ai.enabled ? "ON" : "OFF"}`, body.crmOwnerSync && `follow LeadSquared owner ${body.crmOwnerSync.enabled ? "ON" : "OFF"}`, body.crmPaused && `LeadSquared sync ${body.crmPaused.enabled ? "PAUSED" : "RESUMED"}`, body.welcome && "welcome", body.away && "away", body.flowNudge && "flow nudge", body.flowReminders && "flow reminders"].filter(Boolean).join(" + "));
    const [welcome, away, aiEnabled, flowNudge, flowReminders, crmOwnerSync, crmPaused] = await Promise.all([getWelcomeSetting(), getAwaySetting(), isAiEnabled(), getFlowNudge(), getFlowReminders(), getSetting<boolean>("crm_owner_sync_enabled", false), getSetting<boolean>("lsq_paused", false)]);
    return NextResponse.json({ welcome, away, ai: { enabled: aiEnabled }, flowNudge, flowReminders, crmOwnerSync: { enabled: crmOwnerSync === true }, crmPaused: { enabled: crmPaused === true } });
  } catch (err) {
    return NextResponse.json(errorBody(err), { status: 500 });
  }
});

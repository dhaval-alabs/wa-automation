export const maxDuration = 60;
import { NextResponse } from "next/server";
import { requireRoleAdmin, currentUser } from "@/lib/auth";
import { getSetting, setSetting } from "@/lib/store";
import { runHealthChecks } from "@/lib/health";
import { logActivity } from "@/lib/team";
import { scoped } from "@/lib/routescope";

export const dynamic = "force-dynamic";

// GET — run the liveness checks NOW (Meta token + webhook subscription per
// number, cron tick, inbound freshness, CRM-sync backlog) and return them with
// the alert-phone setting for the Settings → System health card.
export const GET = scoped(async () => {
  if (!(await requireRoleAdmin())) return NextResponse.json({ error: "Admins only" }, { status: 403 });
  // Scoped to the caller's own business. Today that is Analytix Labs and the
  // answer is identical to the unscoped one, so this card does not change. Once
  // Mindbird has customers, each admin sees their own numbers without this
  // screen being touched again — and, crucially, never sees anyone else's.
  const user = await currentUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const [checks, alertPhone] = await Promise.all([runHealthChecks(user.tenantId), getSetting<string>("alert_phone", "")]);
  return NextResponse.json({ checks, alertPhone, checkedAt: new Date().toISOString() });
});

// POST { alertPhone } — set (or clear with "") the number that receives hourly
// failure alerts on WhatsApp. Digits with country code.
export const POST = scoped(async (req: Request) => {
  if (!(await requireRoleAdmin())) return NextResponse.json({ error: "Admins only" }, { status: 403 });
  let body: { alertPhone?: string };
  try { body = await req.json(); } catch { return NextResponse.json({ error: "Invalid JSON" }, { status: 400 }); }
  const phone = (body.alertPhone ?? "").replace(/\D/g, "");
  if (phone && (phone.length < 10 || phone.length > 15)) return NextResponse.json({ error: "Alert phone must be 10–15 digits (with country code) or empty to disable." }, { status: 400 });
  await setSetting("alert_phone", phone);
  logActivity(await currentUser(), "health.alertphone", phone ? `…${phone.slice(-4)}` : "disabled");
  return NextResponse.json({ alertPhone: phone });
});

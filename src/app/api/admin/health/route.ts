export const maxDuration = 60;
import { NextResponse } from "next/server";
import { requireRoleAdmin, currentUser, isPlatformOwner } from "@/lib/auth";
import { getSetting, setSetting } from "@/lib/store";
import { getPlatformSetting, setPlatformSetting } from "@/lib/platformsettings";
import { runHealthChecks, acceptTemplates } from "@/lib/health";
import { errorBody } from "@/lib/plainerror";
import { logActivity } from "@/lib/team";
import { scoped } from "@/lib/routescope";

export const dynamic = "force-dynamic";

// GET — run the liveness checks NOW (Meta token + webhook subscription per
// number, cron tick, inbound freshness, CRM-sync backlog) and return them with
// the alert-phone setting for the Settings → System health card.
export const GET = scoped(async (req: Request) => {
  if (!(await requireRoleAdmin())) return NextResponse.json({ error: "Admins only" }, { status: 403 });
  // Scoped to the caller's own business. Today that is Analytix Labs and the
  // answer is identical to the unscoped one, so this card does not change. Once
  // Mindbird has customers, each admin sees their own numbers without this
  // screen being touched again — and, crucially, never sees anyone else's.
  const user = await currentUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  // ?force=1 is the "check again" button. It shortens the cache window
  // rather than removing it — each channel costs five or six Graph calls, so
  // an uncapped refresh is a way to spend seventy of them per click, which is
  // how Meta's per-WABA limit was reached on 16 Oct. See healthcache.ts.
  const force = new URL(req.url).searchParams.get("force") === "1";
  // The alert number is the PLATFORM's (see POST): only the owner sees it.
  const owner = await isPlatformOwner();
  const [checks, alertPhone, allowedAppIds] = await Promise.all([
    runHealthChecks(user.tenantId, { force }),
    owner ? getPlatformSetting<string>("alert_phone", "") : Promise.resolve(null),
    getSetting<string[]>("waba_allowed_app_ids", []),
  ]);
  return NextResponse.json({ checks, alertPhone, canSetAlertPhone: owner, allowedAppIds, checkedAt: new Date().toISOString() });
});

// POST { alertPhone? , allowedAppIds? } — the two settings this card owns.
//
// `allowedAppIds` is the acknowledgement list behind the "UNRECOGNISED APP ON
// THIS WABA" check. The check's own text has always said "add the id to
// Settings → allowed app ids" and there was NO SUCH SCREEN — the setting was
// read by health.ts and written by nothing, so the only way to clear a warning
// about an app you own was to edit the database by hand. An instruction that
// cannot be followed trains people to ignore the check, which is the one thing
// this check must not become: it is what would surface a WABA hijack.
export const POST = scoped(async (req: Request) => {
  if (!(await requireRoleAdmin())) return NextResponse.json({ error: "Admins only" }, { status: 403 });
  let body: { alertPhone?: string; allowedAppIds?: string[] | string; acceptTemplates?: string };
  try { body = await req.json(); } catch { return NextResponse.json({ error: "Invalid JSON" }, { status: 400 }); }

  // "These are ours" on a FAILING message-templates row. The business is the
  // session's; the account must be on one of its own numbers, and the names
  // are re-read from Meta (health.acceptTemplates), never taken from here.
  if (body.acceptTemplates !== undefined) {
    const user = await currentUser();
    if (!user?.tenantId) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    try {
      const r = await acceptTemplates(user.tenantId, String(body.acceptTemplates));
      logActivity(user, "health.templates.accept", `${r.accepted.join(", ") || "nothing new"} on …${String(body.acceptTemplates).slice(-4)}`);
      return NextResponse.json(r);
    } catch (e) {
      return NextResponse.json(errorBody(e instanceof Error ? e.message : String(e)), { status: 400 });
    }
  }

  if (body.allowedAppIds !== undefined) {
    // Accept a textarea or an array. Meta app ids are numeric; anything else is
    // a paste accident and is rejected rather than silently stored, because a
    // malformed entry would never match and the warning would stay up with no
    // explanation.
    const raw = Array.isArray(body.allowedAppIds) ? body.allowedAppIds : String(body.allowedAppIds).split(/[\s,]+/);
    const ids = [...new Set(raw.map(v => String(v).trim()).filter(Boolean))];
    const bad = ids.filter(v => !/^\d{6,25}$/.test(v));
    if (bad.length) return NextResponse.json({ error: `Not Meta app ids: ${bad.join(", ")}. They are numeric, e.g. 481783677132218.` }, { status: 400 });
    await setSetting("waba_allowed_app_ids", ids);
    logActivity(await currentUser(), "health.allowedapps", ids.join(", ") || "cleared");
    return NextResponse.json({ allowedAppIds: ids });
  }

  // The alert number is the platform's, not this business's: the hourly sweep
  // (health.drainHealthAlerts) sends EVERY failure on the platform to it, other
  // businesses' numbers included, and reads it with getPlatformSetting. Saved
  // here with the workspace-scoped setSetting it only reached that row because
  // the company's workspace IS the row platformsettings pins, so an Analytix
  // Labs admin could point the platform's alerts anywhere, and the owner, who
  // since 9 Dec works in their own business, saved to a row nothing read.
  if (!(await isPlatformOwner())) {
    return NextResponse.json({ error: "Only the person who runs Mindbird can change where platform alerts go." }, { status: 403 });
  }
  const phone = (body.alertPhone ?? "").replace(/\D/g, "");
  if (phone && (phone.length < 10 || phone.length > 15)) return NextResponse.json({ error: "Alert phone must be 10–15 digits (with country code) or empty to disable." }, { status: 400 });
  await setPlatformSetting("alert_phone", phone);
  logActivity(await currentUser(), "health.alertphone", phone ? `…${phone.slice(-4)}` : "disabled");
  return NextResponse.json({ alertPhone: phone });
});

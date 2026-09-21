import { NextResponse } from "next/server";
import { isPlatformOwner } from "@/lib/auth";
import { listTenantAudit } from "@/lib/tenantadmin";
import { enforcementEnabled } from "@/lib/tenantcontext";
import { verifyTenantDb, preflightPossible, isolationCheck } from "@/lib/tenantpreflight";
import { signupOpen } from "@/lib/signup";
import { getPlatformSetting } from "@/lib/platformsettings";

export const dynamic = "force-dynamic";

// The machinery, and who has been touching it.
//
// Two things that existed but were invisible:
//
//   • tenant_audit (0089) was written on every owner action and only ever read
//     back filtered to ONE tenant, inside that tenant's drawer. There was no
//     way to answer "what has been done to this platform lately", which is the
//     question an audit log is for.
//
//   • the switches that decide how the platform behaves — isolation, signups —
//     were only knowable by reading Vercel's environment settings. On 18 Sep
//     one of them was flipped and the effect was a blank portal with no
//     indication anywhere in the product that anything had changed.
//
// These are ENVIRONMENT variables, so this endpoint reports them and cannot
// change them. That is stated on the screen rather than implied by the absence
// of a button, because "read-only" and "broken" look the same otherwise.
export async function GET() {
  if (!(await isPlatformOwner())) return NextResponse.json({ error: "Owner only" }, { status: 403 });

  const [audit, cronTick, isolation] = await Promise.all([
    listTenantAudit(null, 100).catch(() => []),
    getPlatformSetting<string | null>("cron_last_tick", null).catch(() => null),
    preflightPossible()
      ? verifyTenantDb().then(v => isolationCheck(v, enforcementEnabled())).catch(() => null)
      : Promise.resolve(null),
  ]);

  return NextResponse.json({
    audit,
    switches: [
      {
        key: "MINDBIRD_TENANT_DB",
        label: "Tenant isolation",
        on: enforcementEnabled(),
        // The detail comes from the live probe, so this row answers "would it
        // work?" and not merely "is it set?".
        detail: isolation?.detail ?? "Not configured — SUPABASE_JWT_SECRET is unset.",
        ok: isolation ? isolation.ok : false,
        warn: isolation ? isolation.warn : true,
      },
      {
        key: "MINDBIRD_SIGNUP",
        label: "Self-serve signup",
        on: signupOpen(),
        detail: signupOpen()
          ? "Open — anyone can create a business from /signup."
          : "Closed — /signup returns a holding page and the API refuses.",
        ok: true,
        warn: false,
      },
    ],
    cronLastTick: cronTick,
  });
}

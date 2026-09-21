import { NextResponse } from "next/server";
import { cookies } from "next/headers";
import { isPlatformOwner, currentUser } from "@/lib/auth";
import { listTenants } from "@/lib/tenant";
import { recordTenantAudit } from "@/lib/tenantadmin";
import {
  mintImpersonation, IMPERSONATION_COOKIE, IMPERSONATION_COOKIE_OPTIONS, IMPERSONATION_TTL_SECONDS,
} from "@/lib/impersonation";

export const dynamic = "force-dynamic";

// POST { tenantId }   — start viewing that business's workspace, read-only.
// POST { reset: true } — stop, and go back to your own.
//
// Owner-gated twice over: isPlatformOwner() here, and again on every subsequent
// request in currentUser(), which re-reads the owner list from the environment
// rather than trusting the cookie. The cookie on its own grants nothing.
export async function POST(req: Request) {
  if (!(await isPlatformOwner())) return NextResponse.json({ error: "Owner only" }, { status: 403 });
  const me = await currentUser();
  if (!me) return NextResponse.json({ error: "Unauthenticated" }, { status: 401 });

  let body: { tenantId?: string; reset?: boolean };
  try { body = await req.json(); } catch { return NextResponse.json({ error: "Invalid JSON" }, { status: 400 }); }

  const jar = await cookies();

  if (body.reset) {
    // Recorded even when nothing was active: "stopped impersonating" with no
    // matching start is itself worth being able to see in the log.
    if (me.impersonating) {
      await recordTenantAudit(me.email, "impersonation.stop", me.impersonating.ofTenantId, {
        minutes: Math.round((Date.now() - me.impersonating.startedAt) / 60000),
      });
    }
    jar.delete(IMPERSONATION_COOKIE);
    return NextResponse.json({ success: true, impersonating: null });
  }

  const tenantId = (body.tenantId ?? "").trim();
  if (!tenantId) return NextResponse.json({ error: "Which business?" }, { status: 400 });

  // Resolved against the register rather than taken on trust, so a typo becomes
  // a 404 instead of a session pinned to a tenant that does not exist — which
  // would show an empty portal and look like data loss.
  const tenant = (await listTenants().catch(() => [])).find(t => t.id === tenantId);
  if (!tenant) return NextResponse.json({ error: "No such business" }, { status: 404 });

  // Both edges of the window are logged. A start with no stop is how you find
  // somebody who left it on, and the pair is what makes the window auditable.
  await recordTenantAudit(me.email, "impersonation.start", tenant.id, { tenant: tenant.name });

  jar.set(IMPERSONATION_COOKIE, await mintImpersonation(tenant.id, me.email), IMPERSONATION_COOKIE_OPTIONS);
  return NextResponse.json({
    success: true,
    impersonating: { tenantId: tenant.id, name: tenant.name, expiresInSeconds: IMPERSONATION_TTL_SECONDS },
  });
}

// GET — who, if anyone, is being impersonated right now. Used by the banner so
// it can render from server truth rather than from whatever the browser last
// remembered.
export async function GET() {
  // Gated like every other owner handler. It still answers while impersonating:
  // impersonation swaps the tenant, never the email, so isPlatformOwner() —
  // which reads the email against the environment — stays true throughout.
  if (!(await isPlatformOwner())) return NextResponse.json({ impersonating: null }, { status: 403 });
  const me = await currentUser();
  if (!me?.impersonating) return NextResponse.json({ impersonating: null });
  const tenant = (await listTenants().catch(() => [])).find(t => t.id === me.impersonating!.ofTenantId);
  return NextResponse.json({
    impersonating: {
      tenantId: me.impersonating.ofTenantId,
      name: tenant?.name ?? "Unknown business",
      startedAt: me.impersonating.startedAt,
    },
  });
}

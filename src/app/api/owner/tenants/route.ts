import { NextResponse } from "next/server";
import { isPlatformOwner, currentUser } from "@/lib/auth";
import { listTenants, ownerTenantId } from "@/lib/tenant";
import { createTenant, listTenantAudit, normaliseSlug, slugProblem } from "@/lib/tenantadmin";
import { errorBody } from "@/lib/plainerror";

export const dynamic = "force-dynamic";

// The tenant register, and the one way to add to it.
//
// Gated here as well as in the owner layout: this route is addressable directly
// and a layout only protects what renders through it.

export async function GET() {
  if (!(await isPlatformOwner())) return NextResponse.json({ error: "Owner only" }, { status: 403 });
  try {
    const [tenants, audit] = await Promise.all([listTenants(), listTenantAudit(null, 30)]);
    // Which business the owner works in (OWNER_TENANT_ID), so the screen can
    // say so — and so a setting that did not take effect is visible.
    return NextResponse.json({ tenants, audit, ownerTenantId: ownerTenantId() });
  } catch (err) {
    return NextResponse.json({ ...errorBody(String(err instanceof Error ? err.message : err)) }, { status: 500 });
  }
}

export async function POST(req: Request) {
  if (!(await isPlatformOwner())) return NextResponse.json({ error: "Owner only" }, { status: 403 });
  const actor = (await currentUser())?.email ?? "";

  let body: { name?: string; slug?: string; status?: string; plan?: string | null; trialEndsAt?: string | null; notes?: string };
  try { body = await req.json(); } catch { return NextResponse.json({ error: "Invalid JSON" }, { status: 400 }); }

  // Validate the slug before the insert so the message names the field rather
  // than a database constraint.
  const slug = normaliseSlug(body.slug || body.name || "");
  const problem = slugProblem(slug);
  if (problem) return NextResponse.json({ ...errorBody(problem), field: "slug" }, { status: 400 });

  try {
    const tenant = await createTenant({
      name: body.name ?? "",
      slug,
      status: body.status as never,
      plan: body.plan ?? null,
      trialEndsAt: body.trialEndsAt ?? null,
      notes: body.notes ?? "",
    }, actor);
    return NextResponse.json({ tenant }, { status: 201 });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    // A taken slug or a rejected field is the caller's to fix, not a fault.
    const bad = /already taken|required|too long|too short|reserved|Unknown status|Unknown plan|lowercase/i.test(message);
    return NextResponse.json({ ...errorBody(message) }, { status: bad ? 400 : 500 });
  }
}

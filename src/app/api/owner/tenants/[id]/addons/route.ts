import { NextResponse } from "next/server";
import { isPlatformOwner, currentUser } from "@/lib/auth";
import { serviceDb } from "@/lib/supabase";
import { recordTenantAudit } from "@/lib/tenantadmin";
import { errorBody } from "@/lib/plainerror";

export const dynamic = "force-dynamic";

// A business's add-ons and Enterprise limits. Owner only: billing grants these,
// a business never grants itself one. Every change is audited.

const LIMIT_KEYS = ["storage_gb", "max_photo_mb", "max_file_mb", "file_retention_months", "fast_search_months", "voice_retention_days"] as const;

export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  if (!(await isPlatformOwner())) return NextResponse.json({ error: "Owner only" }, { status: 403 });
  const { id } = await params;
  const db = serviceDb();
  const [grants, catalogue, tenant] = await Promise.all([
    db.from("wa_tenant_addons").select("id, addon_code, quantity, starts_at, ends_at, created_at").eq("tenant_id", id).order("created_at", { ascending: false }),
    db.from("wa_addons").select("code, name, kind, storage_gb, history_months, plan_tier, price_monthly_paise").eq("active", true).order("sort"),
    db.from("tenants").select("plan, limits_override").eq("id", id).maybeSingle(),
  ]);
  if (grants.error || catalogue.error) {
    return NextResponse.json({ error: "Add-ons are not set up yet (run migration 0124)." }, { status: 503 });
  }
  return NextResponse.json({ grants: grants.data, catalogue: catalogue.data, plan: tenant.data?.plan ?? null, override: tenant.data?.limits_override ?? {} });
}

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  if (!(await isPlatformOwner())) return NextResponse.json({ error: "Owner only" }, { status: 403 });
  const { id } = await params;
  const actor = (await currentUser())?.email ?? "";
  const body = await req.json().catch(() => ({})) as Record<string, unknown>;
  const db = serviceDb();

  if (body.action === "grant") {
    const code = typeof body.code === "string" ? body.code : "";
    const quantity = Number.isInteger(body.quantity) ? (body.quantity as number) : 1;
    if (quantity < 1 || quantity > 100) return NextResponse.json({ error: "Quantity must be 1 to 100" }, { status: 400 });
    const { data: addon } = await db.from("wa_addons").select("code, kind, plan_tier").eq("code", code).eq("active", true).maybeSingle();
    if (!addon) return NextResponse.json({ error: "No such add-on" }, { status: 400 });
    // Extended history, extra seats and extra numbers are priced per plan: only the business's own plan's applies.
    if (addon.plan_tier) {
      const { data: t } = await db.from("tenants").select("plan").eq("id", id).maybeSingle();
      if (t?.plan !== addon.plan_tier) {
        return NextResponse.json({ error: `This add-on is for the ${addon.plan_tier} plan; the business is on ${t?.plan ?? "no plan"}. Change the plan first.` }, { status: 400 });
      }
    }
    const endsAt = typeof body.endsAt === "string" && body.endsAt ? new Date(body.endsAt) : null;
    if (endsAt && Number.isNaN(endsAt.getTime())) return NextResponse.json({ error: "Bad end date" }, { status: 400 });
    const { data, error } = await db.from("wa_tenant_addons")
      .insert({ tenant_id: id, addon_code: code, quantity, ends_at: endsAt?.toISOString() ?? null }).select("id").single();
    if (error) return NextResponse.json({ ...errorBody(error.message) }, { status: 500 });
    await recordTenantAudit(actor, "tenant.addon.grant", id, { code, quantity, endsAt: endsAt?.toISOString() ?? null });
    return NextResponse.json({ ok: true, id: data.id });
  }

  if (body.action === "end") {
    const grantId = typeof body.grantId === "string" ? body.grantId : "";
    const { data, error } = await db.from("wa_tenant_addons").update({ ends_at: new Date().toISOString() })
      .eq("id", grantId).eq("tenant_id", id).select("addon_code").maybeSingle();
    if (error) return NextResponse.json({ ...errorBody(error.message) }, { status: 500 });
    if (!data) return NextResponse.json({ error: "No such add-on on this business" }, { status: 404 });
    await recordTenantAudit(actor, "tenant.addon.end", id, { grantId, code: data.addon_code });
    return NextResponse.json({ ok: true });
  }

  if (body.action === "override") {
    // Enterprise deals: whole numbers above zero, or null for unlimited. Anything else is refused.
    const raw = (body.limits ?? {}) as Record<string, unknown>;
    const clean: Record<string, number | null> = {};
    for (const k of Object.keys(raw)) {
      if (!(LIMIT_KEYS as readonly string[]).includes(k)) return NextResponse.json({ error: `Unknown limit: ${k}` }, { status: 400 });
      const v = raw[k];
      if (v === null) clean[k] = null;
      else if (typeof v === "number" && Number.isInteger(v) && v > 0 && v <= 100_000) clean[k] = v;
      else if (v === "" || v === undefined) continue;
      else return NextResponse.json({ error: `${k} must be a whole number above 0, or empty` }, { status: 400 });
    }
    const { error } = await db.from("tenants").update({ limits_override: clean }).eq("id", id);
    if (error) return NextResponse.json({ ...errorBody(error.message) }, { status: 500 });
    await recordTenantAudit(actor, "tenant.limits.override", id, { limits: clean });
    return NextResponse.json({ ok: true });
  }

  return NextResponse.json({ error: "Unknown action" }, { status: 400 });
}

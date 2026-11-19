import { NextResponse } from "next/server";
import { requireAdmin } from "@/lib/auth";
import { scoped } from "@/lib/routescope";
import { callerTenantId } from "@/lib/tenantstore";
import { serviceDb } from "@/lib/supabase";
import { limitsFor, storageUsedBytes, storageState } from "@/lib/planlimits";

export const dynamic = "force-dynamic";

// Settings > Files and storage: what this business's plan allows, how much it
// stores, and the add-ons it can buy. Read-only; add-ons are granted by billing
// (the owner board), never from here. The business is the session's.
export const GET = scoped(async () => {
  if (!(await requireAdmin())) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const tenantId = callerTenantId();
  if (!tenantId) return NextResponse.json({ error: "No workspace" }, { status: 403 });

  const [limits, used] = await Promise.all([limitsFor(tenantId), storageUsedBytes(tenantId)]);
  const db = serviceDb();
  const [{ data: tenant }, { data: catalogue }, { data: mine }] = await Promise.all([
    db.from("tenants").select("plan").eq("id", tenantId).maybeSingle(),
    db.from("wa_addons").select("code, name, kind, storage_gb, history_months, plan_tier, price_monthly_paise, aed_price_monthly_fils").eq("active", true).order("sort"),
    db.from("wa_tenant_addons").select("addon_code, quantity, starts_at, ends_at").eq("tenant_id", tenantId),
  ]);
  const { data: plan } = tenant?.plan
    ? await db.from("wa_plans").select("tier, name").eq("tier", tenant.plan).maybeSingle()
    : { data: null };

  // Offer only what fits: storage packs always, Extended history for this plan.
  const offers = (catalogue ?? []).filter(a => a.kind === "storage" || (a.kind === "history" && a.plan_tier === (plan?.tier ?? "inbox")));
  const now = Date.now();
  const active = (mine ?? []).filter(a => (!a.starts_at || Date.parse(a.starts_at) <= now) && (!a.ends_at || Date.parse(a.ends_at) > now));

  return NextResponse.json({
    plan: plan ? { tier: plan.tier, name: plan.name } : null,
    limits, storage: storageState(limits, used),
    offers, active,
  });
});

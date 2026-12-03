import { NextResponse } from "next/server";
import { isPlatformOwner } from "@/lib/auth";
import { listTenants } from "@/lib/tenant";
import { tenantStats } from "@/lib/ownerstats";
import { listPlans, limitState, monthlyCharge } from "@/lib/ownerplans";
import { errorBody } from "@/lib/plainerror";

export const dynamic = "force-dynamic";

// The fast half of the owner board: the register, database counts, and each
// tenant's plan with usage measured against its limits. Renders immediately,
// before the live Meta checks come back from /api/owner/health.
//
// Gated here as well as in the owner layout. This route is addressable
// directly, and a layout only protects what renders through it.
export async function GET() {
  if (!(await isPlatformOwner())) return NextResponse.json({ error: "Owner only" }, { status: 403 });
  try {
    const [tenants, catalogue] = await Promise.all([listTenants(), listPlans()]);
    const byTier = new Map(catalogue.plans.map(p => [p.tier, p]));

    const rows = await Promise.all(tenants.map(async t => {
      const stats = await tenantStats(t.id);
      const plan = t.plan ? byTier.get(t.plan) ?? null : null;
      return {
        ...t,
        stats,
        plan: plan ? { tier: plan.tier, name: plan.name, includedSeats: plan.includedSeats, features: plan.features } : null,
        // A tenant on a tier that no longer exists in the catalogue. Surfaced
        // rather than silently treated as unplanned, because it means somebody
        // deleted a plan row that a tenant still points at.
        planMissing: !!t.plan && !plan,
        limits: plan
          ? {
              seats: limitState(stats.members, plan.includedSeats),
              numbers: limitState(stats.channels, plan.maxNumbers),
              messages: limitState(stats.messages30d, plan.maxMessagesMonth),
            }
          : null,
        charge: monthlyCharge(plan, stats.members),
      };
    }));

    // Platform totals. Only tenants with a PRICED plan contribute — an
    // estimate that quietly counted unpriced tiers as zero would report a
    // smaller number than reality and present it as measured.
    const priced = rows.filter(r => !r.charge.unpriced);
    return NextResponse.json({
      tenants: rows,
      plansAvailable: catalogue.available,
      totals: {
        tenants: rows.length,
        priced: priced.length,
        unpriced: rows.length - priced.length,
        mrrPaise: priced.reduce((sum, r) => sum + (r.charge.subtotalPaise ?? 0), 0),
        byTier: rows.reduce<Record<string, number>>((acc, r) => {
          const k = r.plan?.tier ?? "none";
          acc[k] = (acc[k] ?? 0) + 1;
          return acc;
        }, {}),
        trialsEndingSoon: rows.filter(r => r.trialEndsAt && new Date(r.trialEndsAt).getTime() - Date.now() < 7 * 86400_000 && new Date(r.trialEndsAt) > new Date()).length,
        inGrace: rows.filter(r => r.status === "grace").length,
      },
    });
  } catch (err) {
    // The register failing is not "no tenants" — say so, so the board can show
    // an error rather than an empty platform.
    return NextResponse.json({ ...errorBody(err instanceof Error ? err.message : "Could not read the register") }, { status: 500 });
  }
}

import { NextResponse } from "next/server";
import { isPlatformOwner } from "@/lib/auth";
import { listTenants } from "@/lib/tenant";
import { listPlans } from "@/lib/ownerplans";
import { summarise, signupsByDay, type RevTenant, type RevPlan } from "@/lib/revenue";
import { errorBody } from "@/lib/plainerror";

export const dynamic = "force-dynamic";

// GET /api/owner/revenue?days=90 — the money view.
//
// Gated here as well as in the owner layout, because this route is
// addressable directly and a layout only protects what renders through it.
//
// Every figure is an ESTIMATE at list price. Nothing is invoiced yet, so the
// payload says so in a field rather than leaving the page to remember.
export async function GET(req: Request) {
  if (!(await isPlatformOwner())) return NextResponse.json({ error: "Owner only" }, { status: 403 });

  const days = Math.min(Math.max(Number(new URL(req.url).searchParams.get("days")) || 90, 7), 365);

  try {
    const [tenants, catalogue] = await Promise.all([listTenants(), listPlans()]);

    const rows: RevTenant[] = tenants.map(t => ({
      id: t.id, name: t.name, status: t.status, plan: t.plan,
      createdAt: t.createdAt, trialEndsAt: t.trialEndsAt,
      renewsAt: t.renewsAt, deletedAt: t.deletedAt,
    }));
    // basePricePaise, not a cast at a guessed field name. An earlier draft
    // read `priceMonthly`, which does not exist on Plan — every figure would
    // have been zero and nothing would have said why.
    const plans: RevPlan[] = catalogue.plans.map(p => ({
      tier: p.tier, name: p.name, basePricePaise: p.basePricePaise,
    }));

    return NextResponse.json({
      ...summarise(rows, plans),
      signups: signupsByDay(rows, days),
      days,
      // Load-bearing. The page prints this rather than inventing its own
      // wording, so the caveat cannot drift away from the numbers it covers.
      estimated: true,
      basis: "List price against current plan assignments. Nothing has been invoiced.",
      plansAvailable: catalogue.available,
    });
  } catch (e) {
    return NextResponse.json({ ...errorBody(e instanceof Error ? e.message : "Revenue could not be read") }, { status: 500 });
  }
}

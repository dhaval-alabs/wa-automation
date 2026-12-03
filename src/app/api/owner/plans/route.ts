import { NextResponse } from "next/server";
import { isPlatformOwner, currentUser } from "@/lib/auth";
import { listPlans, savePlan, rupeesToPaise, type PlanPatch } from "@/lib/ownerplans";
import { recordTenantAudit } from "@/lib/tenantadmin";
import { errorBody } from "@/lib/plainerror";

export const dynamic = "force-dynamic";

// The plan catalogue.
//
// 0084 seeded three tiers with NULL prices and nothing in the portal could set
// one, so all three are still unpriced — which means nobody can be invoiced.
// This is that missing screen's endpoint.
//
// Deliberately NOT wrapped in scoped(): the catalogue is platform-level and
// `wa_plans` has RLS enabled with no policy (0089), so a tenant-confined client
// sees nothing in it at all. isPlatformOwner() is the gate, as on every other
// /api/owner route.

export async function GET() {
  if (!(await isPlatformOwner())) return NextResponse.json({ error: "Owner only" }, { status: 403 });
  try {
    const { plans, available } = await listPlans();
    return NextResponse.json({ plans, available });
  } catch (err) {
    // Never report a real failure as an empty catalogue: "no plans" and "the
    // read broke" look identical on screen and mean opposite things.
    return NextResponse.json({ ...errorBody(err instanceof Error ? err.message : "Plan catalogue unavailable") }, { status: 500 });
  }
}

// PATCH { tier, name?, baseRupees?, seatRupees?, includedSeats?, maxNumbers?,
//         maxMessagesMonth?, active? }
//
// Money arrives in RUPEES because that is what the person typed; it is
// converted here, once, at the boundary. Everything inside the application is
// paise.
export async function PATCH(req: Request) {
  if (!(await isPlatformOwner())) return NextResponse.json({ error: "Owner only" }, { status: 403 });

  let body: {
    tier?: string; name?: string;
    baseRupees?: string | number | null; seatRupees?: string | number | null;
    includedSeats?: number; maxNumbers?: number | null; maxMessagesMonth?: number | null;
    active?: boolean;
  };
  try { body = await req.json(); } catch { return NextResponse.json({ error: "Invalid JSON" }, { status: 400 }); }

  const tier = (body.tier ?? "").trim();
  if (!tier) return NextResponse.json({ error: "Which tier?" }, { status: 400 });

  const patch: PlanPatch = {};
  if (body.name !== undefined) patch.name = body.name;
  if (body.includedSeats !== undefined) patch.includedSeats = body.includedSeats;
  if (body.maxNumbers !== undefined) patch.maxNumbers = body.maxNumbers;
  if (body.maxMessagesMonth !== undefined) patch.maxMessagesMonth = body.maxMessagesMonth;
  if (body.active !== undefined) patch.active = body.active;

  // undefined back from rupeesToPaise means "that is not a number", which is a
  // rejection — NOT "leave it alone". Letting it fall through as absent would
  // silently discard the edit and report success.
  for (const [field, key] of [["baseRupees", "basePricePaise"], ["seatRupees", "pricePerSeatPaise"]] as const) {
    if (body[field] === undefined) continue;
    const paise = rupeesToPaise(body[field]);
    if (paise === undefined) return NextResponse.json({ error: `${field === "baseRupees" ? "Base price" : "Per-seat price"} must be a number in rupees, or blank to unset it` }, { status: 400 });
    patch[key] = paise;
  }

  try {
    const before = (await listPlans()).plans.find(p => p.tier === tier.toLowerCase()) ?? null;
    const plan = await savePlan(tier, patch);

    // Pricing changes what customers are charged, so who changed it and when is
    // not optional. tenantId is null because a tier belongs to no one business —
    // 0089 made that column nullable for exactly this.
    const changed: Record<string, unknown> = {};
    for (const k of Object.keys(patch) as (keyof PlanPatch)[]) {
      const from = before ? before[k as keyof typeof before] : undefined;
      if (JSON.stringify(from) !== JSON.stringify(plan[k as keyof typeof plan])) {
        changed[k] = { from: from ?? null, to: plan[k as keyof typeof plan] ?? null };
      }
    }
    await recordTenantAudit((await currentUser())?.email ?? "owner", "plan.update", null, { tier: plan.tier, ...changed });

    return NextResponse.json({ success: true, plan });
  } catch (err) {
    return NextResponse.json({ ...errorBody(err instanceof Error ? err.message : "Could not save the plan") }, { status: 400 });
  }
}

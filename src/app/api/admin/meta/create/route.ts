import { NextResponse } from "next/server";
import { requireRoleAdmin, currentUser } from "@/lib/auth";
import { getAdsAccountId, getAdsPageId, createCtwaCampaign, type CtwaInput, type AdObjective, type BidStrategy } from "@/lib/ads";
import { logActivity } from "@/lib/team";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

// POST — create a full Click-to-WhatsApp campaign (campaign → ad set →
// creative → ad). Admin-only; created PAUSED unless activate=true.
export async function POST(req: Request) {
  if (!(await requireRoleAdmin())) return NextResponse.json({ error: "Admins only" }, { status: 403 });
  let body: {
    name?: string; budget?: number; activate?: boolean;
    objective?: AdObjective; specialAdCategories?: string[]; destinationType?: "WHATSAPP" | "MESSENGER";
    budgetLevel?: "campaign" | "adset"; budgetType?: "daily" | "lifetime";
    startTime?: string | null; endTime?: string | null; bidStrategy?: BidStrategy; bidAmount?: number | null;
    placements?: "advantage" | "manual"; publisherPlatforms?: string[];
    targeting?: CtwaInput["targeting"];
    creative?: CtwaInput["creative"];
  };
  try { body = await req.json(); } catch { return NextResponse.json({ error: "Invalid JSON" }, { status: 400 }); }

  const [accountId, pageId] = await Promise.all([getAdsAccountId(), getAdsPageId()]);
  if (!accountId) return NextResponse.json({ error: "Connect an ad account first" }, { status: 400 });
  if (!pageId) return NextResponse.json({ error: "Set your Facebook Page ID first (Meta Ads → settings)" }, { status: 400 });
  if (!body.name?.trim()) return NextResponse.json({ error: "Give the campaign a name" }, { status: 400 });
  if (!body.budget || body.budget <= 0) return NextResponse.json({ error: "Set a budget" }, { status: 400 });
  if (body.budgetType === "lifetime" && !body.endTime) return NextResponse.json({ error: "Lifetime budgets need an end date" }, { status: 400 });
  if (!body.creative?.primaryText?.trim() || !body.creative?.headline?.trim()) return NextResponse.json({ error: "Write the ad text and headline" }, { status: 400 });

  const r = await createCtwaCampaign({
    accountId, pageId,
    name: body.name.trim(),
    objective: body.objective ?? "OUTCOME_ENGAGEMENT",
    specialAdCategories: Array.isArray(body.specialAdCategories) ? body.specialAdCategories : [],
    destinationType: body.destinationType === "MESSENGER" ? "MESSENGER" : "WHATSAPP",
    budgetLevel: body.budgetLevel === "campaign" ? "campaign" : "adset",
    budgetType: body.budgetType === "lifetime" ? "lifetime" : "daily",
    budget: body.budget,
    startTime: body.startTime ?? null,
    endTime: body.endTime ?? null,
    bidStrategy: body.bidStrategy ?? "LOWEST_COST_WITHOUT_CAP",
    bidAmount: body.bidAmount ?? null,
    placements: body.placements === "manual" ? "manual" : "advantage",
    publisherPlatforms: Array.isArray(body.publisherPlatforms) ? body.publisherPlatforms : [],
    targeting: {
      countries: body.targeting?.countries ?? [],
      cities: body.targeting?.cities ?? [],
      regions: body.targeting?.regions ?? [],
      ageMin: body.targeting?.ageMin ?? 18,
      ageMax: body.targeting?.ageMax ?? 65,
      genders: body.targeting?.genders ?? [],
      interests: body.targeting?.interests ?? [],
      locales: body.targeting?.locales ?? [],
      customAudiences: body.targeting?.customAudiences ?? [],
      excludedCustomAudiences: body.targeting?.excludedCustomAudiences ?? [],
      advantageAudience: body.targeting?.advantageAudience ?? false,
    },
    creative: body.creative,
    activate: body.activate === true,
  });

  if (!r.ok) return NextResponse.json({ error: `Failed at the ${r.stage}: ${r.error}`, campaignId: r.campaignId ?? null }, { status: 502 });
  logActivity(await currentUser(), "ads.create", `${body.name} (${body.activate ? "live" : "paused"})`);
  return NextResponse.json({ success: true, campaignId: r.campaignId, adId: r.adId });
}

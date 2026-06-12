import { NextResponse } from "next/server";
import { requireRoleAdmin, currentUser } from "@/lib/auth";
import { getAdsAccountId, getAdsPageId, createCtwaCampaign, type CtwaInput } from "@/lib/ads";
import { logActivity } from "@/lib/team";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

// POST — create a full Click-to-WhatsApp campaign (campaign → ad set →
// creative → ad). Admin-only; created PAUSED unless activate=true.
export async function POST(req: Request) {
  if (!(await requireRoleAdmin())) return NextResponse.json({ error: "Admins only" }, { status: 403 });
  let body: {
    name?: string; dailyBudget?: number; activate?: boolean;
    targeting?: CtwaInput["targeting"];
    creative?: CtwaInput["creative"];
  };
  try { body = await req.json(); } catch { return NextResponse.json({ error: "Invalid JSON" }, { status: 400 }); }

  const [accountId, pageId] = await Promise.all([getAdsAccountId(), getAdsPageId()]);
  if (!accountId) return NextResponse.json({ error: "Connect an ad account first" }, { status: 400 });
  if (!pageId) return NextResponse.json({ error: "Set your Facebook Page ID first (Meta Ads → settings)" }, { status: 400 });
  if (!body.name?.trim()) return NextResponse.json({ error: "Give the campaign a name" }, { status: 400 });
  if (!body.dailyBudget || body.dailyBudget <= 0) return NextResponse.json({ error: "Set a daily budget" }, { status: 400 });
  if (!body.creative?.primaryText?.trim() || !body.creative?.headline?.trim()) return NextResponse.json({ error: "Write the ad text and headline" }, { status: 400 });

  const r = await createCtwaCampaign({
    accountId, pageId,
    name: body.name.trim(),
    dailyBudget: body.dailyBudget,
    targeting: {
      countries: body.targeting?.countries ?? [],
      cities: body.targeting?.cities ?? [],
      regions: body.targeting?.regions ?? [],
      ageMin: body.targeting?.ageMin ?? 18,
      ageMax: body.targeting?.ageMax ?? 65,
      interests: body.targeting?.interests ?? [],
    },
    creative: body.creative,
    activate: body.activate === true,
  });

  if (!r.ok) return NextResponse.json({ error: `Failed at the ${r.stage}: ${r.error}`, campaignId: r.campaignId ?? null }, { status: 502 });
  logActivity(await currentUser(), "ads.create", `${body.name} (${body.activate ? "live" : "paused"})`);
  return NextResponse.json({ success: true, campaignId: r.campaignId, adId: r.adId });
}

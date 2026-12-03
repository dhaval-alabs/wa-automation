import { NextResponse } from "next/server";
import { requireAdmin } from "@/lib/auth";
import { listAdSets, listAds, getAdsAccountId, getAccountTimezone, type DatePreset } from "@/lib/ads";
import { scoped } from "@/lib/routescope";
import { errorBody } from "@/lib/plainerror";

export const dynamic = "force-dynamic";

// GET ?campaignId=&preset= — ad sets + ads inside one campaign, with insights.
export const GET = scoped(async (req: Request) => {
  if (!(await requireAdmin())) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const url = new URL(req.url);
  const campaignId = url.searchParams.get("campaignId");
  const presetRaw = url.searchParams.get("preset") ?? "last_7d";
  const preset: DatePreset = presetRaw === "today" || presetRaw === "last_30d" ? presetRaw : "last_7d";
  if (!campaignId) return NextResponse.json({ error: "campaignId required" }, { status: 400 });

  const tz = await getAccountTimezone(await getAdsAccountId()).catch(() => undefined);
  const [sets, ads] = await Promise.all([listAdSets(campaignId, preset, tz), listAds(campaignId, preset, tz)]);
  return NextResponse.json({ adsets: sets.adsets, ads: ads.ads, ...errorBody(sets.error ?? ads.error ?? null) });
});

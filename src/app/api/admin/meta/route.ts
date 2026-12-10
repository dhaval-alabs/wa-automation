import { NextResponse } from "next/server";
import { requireAdmin, requireRoleAdmin, currentUser } from "@/lib/auth";
import { getAdsAccountId, setAdsAccountId, getAdsPageId, setAdsPageId, getAdAccount, listAdCampaigns, adAttribution, adsLoginSource, type DatePreset } from "@/lib/ads";
import { listPortalCampaignIds } from "@/lib/adsmeta";
import { missingFromLive, archiveStats, presetRange } from "@/lib/adsarchive";
import { logActivity } from "@/lib/team";
import { scoped } from "@/lib/routescope";
import { errorBody } from "@/lib/plainerror";

export const dynamic = "force-dynamic";

// GET ?preset=today|last_7d|last_30d — connection status, account, campaigns
// with insights, and CTWA lead attribution from our own contacts.
export const GET = scoped(async (req: Request) => {
  if (!(await requireAdmin())) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const presetRaw = new URL(req.url).searchParams.get("preset") ?? "last_7d";
  const preset: DatePreset = presetRaw === "today" || presetRaw === "last_30d" ? presetRaw : "last_7d";

  // `login` says whose Facebook login the ads run on — this business's own
  // ("own"), the deployment's (company only, "server") or none — so the screen
  // can offer Connect with Facebook instead of steps nobody else can follow.
  const [accountId, pageId, login] = await Promise.all([getAdsAccountId(), getAdsPageId(), adsLoginSource()]);
  if (!accountId) return NextResponse.json({ connected: false, accountId: "", pageId, login });

  // Fetch the account first so we know its reporting timezone, then anchor the
  // campaign insight windows to it (so "today" is included and matches the account).
  const acct = await getAdAccount(accountId);
  const tz = acct.account?.timezoneName;
  const [camps, attribution, portalIds, archive] = await Promise.all([
    listAdCampaigns(accountId, preset, tz),
    adAttribution().catch(() => []),
    listPortalCampaignIds().catch(() => []),
    archiveStats(accountId).catch(() => null),
  ]);

  // Anything the archive has for this window that Meta did not return: a
  // campaign deleted in Ads Manager, or one aged past Meta's 37-month cliff.
  // Without this the spend simply vanishes from every total the portal reports,
  // which is indistinguishable from never having happened.
  const { since, until } = presetRange(preset);
  const recovered = camps.ok
    ? await missingFromLive(accountId, camps.campaigns.map(c => c.id), since, until).catch(() => [])
    : [];

  return NextResponse.json({
    connected: acct.ok,
    accountId,
    pageId,
    login,
    account: acct.account ?? null,
    ...errorBody(acct.ok ? (camps.ok ? null : camps.error) : acct.error),
    // `source` tells the UI which rows Meta can no longer confirm, so a
    // recovered campaign is labelled rather than passed off as live.
    campaigns: [
      ...camps.campaigns.map(c => ({ ...c, source: "live" as const })),
      ...recovered.map(c => ({ ...c, source: "stored" as const })),
    ],
    attribution,
    portalCampaignIds: portalIds,
    archive,
  });
});

// POST { accountId?, pageId? } — save the ad account / Page connection (admins only).
export const POST = scoped(async (req: Request) => {
  if (!(await requireRoleAdmin())) return NextResponse.json({ error: "Admins only" }, { status: 403 });
  let body: { accountId?: string; pageId?: string };
  try { body = await req.json(); } catch { return NextResponse.json({ error: "Invalid JSON" }, { status: 400 }); }

  if (body.pageId !== undefined) {
    const pid = body.pageId.trim();
    if (pid && !/^\d{5,}$/.test(pid)) return NextResponse.json({ error: "Enter the numeric Facebook Page ID" }, { status: 400 });
    await setAdsPageId(pid);
    logActivity(await currentUser(), "ads.connect", `page ${pid || "(cleared)"}`);
    if (body.accountId === undefined) return NextResponse.json({ success: true });
  }

  const id = (body.accountId ?? "").replace(/^act_/, "").trim();
  if (!/^\d{5,}$/.test(id)) return NextResponse.json({ error: "Enter the numeric ad account ID (the number after act_ in Ads Manager's URL)" }, { status: 400 });
  await setAdsAccountId(id);
  logActivity(await currentUser(), "ads.connect", id);
  const acct = await getAdAccount(id);
  return NextResponse.json({ success: true, connected: acct.ok, account: acct.account ?? null, ...errorBody(acct.error ?? null) });
});

import { NextResponse } from "next/server";
import { requireAdmin, requireRoleAdmin, currentUser } from "@/lib/auth";
import { getAdsAccountId, getAdAccount } from "@/lib/ads";
import { archiveStats, snapshotAds, backfillAds, META_RETENTION_MONTHS } from "@/lib/adsarchive";
import { getSetting, setSetting } from "@/lib/store";
import { logActivity } from "@/lib/team";
import { errorMessage } from "@/lib/errors";
import { scoped } from "@/lib/routescope";

export const maxDuration = 300;   // a full 36-month backfill is many paged Graph calls
export const dynamic = "force-dynamic";

// GET — what the local ad archive holds, and whether the sweep is on.
export const GET = scoped(async () => {
  if (!(await requireAdmin())) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const accountId = await getAdsAccountId();
  if (!accountId) return NextResponse.json({ connected: false, stats: null, enabled: false });
  const [stats, enabled] = await Promise.all([
    archiveStats(accountId).catch(() => null),
    getSetting<boolean>("ads_archive_enabled", false),
  ]);
  return NextResponse.json({ connected: true, stats, enabled: enabled === true, retentionMonths: META_RETENTION_MONTHS });
});

// POST { action: "enable" | "disable" | "snapshot" | "backfill", months? }
//
// Admins only: a backfill is dozens of paged Graph calls against the ad
// account, and the enable switch changes what the cron does every six hours.
export const POST = scoped(async (req: Request) => {
  if (!(await requireRoleAdmin())) return NextResponse.json({ error: "Admins only" }, { status: 403 });
  let body: { action?: string; months?: number };
  try { body = await req.json(); } catch { return NextResponse.json({ error: "Invalid JSON" }, { status: 400 }); }

  const accountId = await getAdsAccountId();
  if (!accountId) return NextResponse.json({ error: "Connect an ad account first." }, { status: 400 });
  const who = await currentUser();

  try {
    if (body.action === "enable" || body.action === "disable") {
      const on = body.action === "enable";
      await setSetting("ads_archive_enabled", on);
      logActivity(who, "ads.archive", on ? "backup ON" : "backup OFF");
      return NextResponse.json({ success: true, enabled: on, stats: await archiveStats(accountId).catch(() => null) });
    }

    // Currency is stamped on stored rows so a total can be shown without a
    // second call once the account itself is gone from the token's reach.
    const currency = (await getAdAccount(accountId).catch(() => null))?.account?.currency;

    if (body.action === "snapshot") {
      const r = await snapshotAds(accountId, { currency });
      logActivity(who, "ads.archive", `snapshot ${r.since}→${r.until}: ${r.stored} rows`);
      return NextResponse.json({ success: true, ...r, stats: await archiveStats(accountId).catch(() => null) });
    }

    if (body.action === "backfill") {
      // Capped inside backfillAds at Meta's own limit — asking beyond 37 months
      // returns error #3018 and no data, so a bigger number would just fail.
      const months = Math.min(Math.max(1, Math.round(Number(body.months) || META_RETENTION_MONTHS - 1)), META_RETENTION_MONTHS - 1);
      const r = await backfillAds(accountId, months);
      logActivity(who, "ads.archive", `backfill ${months}mo ${r.since}→${r.until}: ${r.stored} rows`);
      return NextResponse.json({ success: true, ...r, stats: await archiveStats(accountId).catch(() => null) });
    }

    return NextResponse.json({ error: "Unknown action" }, { status: 400 });
  } catch (err) {
    return NextResponse.json({ error: `${errorMessage(err)} — is migration 0077_ads_archive.sql applied?` }, { status: 500 });
  }
});

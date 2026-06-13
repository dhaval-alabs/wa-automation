import { NextResponse } from "next/server";
import { requireAdmin } from "@/lib/auth";
import { getAdsAccountId, listCustomAudiences } from "@/lib/ads";

export const dynamic = "force-dynamic";

// GET — saved/custom audiences on the connected account (for include/exclude).
export async function GET() {
  if (!(await requireAdmin())) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const accountId = await getAdsAccountId();
  if (!accountId) return NextResponse.json({ audiences: [] });
  return NextResponse.json({ audiences: await listCustomAudiences(accountId).catch(() => []) });
}

import { NextResponse } from "next/server";
import { listCampaigns, batchDeliveryStats } from "@/lib/store";

export const dynamic = "force-dynamic";

// GET — every batch plus its live delivery rollup, so the batch view can show
// delivery/read/failure RATES without opening each campaign. Stats come from one
// aggregate query (view 0069); pre-migration they're absent and the UI falls
// back to the campaign row's own stored counts.
export async function GET() {
  try {
    const campaigns = await listCampaigns();
    const stats = await batchDeliveryStats(campaigns.map(c => c.id));
    return NextResponse.json({
      campaigns: campaigns.map(c => {
        const s = stats.get(c.id);
        return s
          ? { ...c, attempted: s.attempted, accepted: s.accepted, delivered: s.delivered, read: s.read, failed: s.failed, skipped: s.skipped }
          : c;
      }),
      // Tells the UI whether rates are trustworthy or it's showing stored counts.
      hasDeliveryStats: stats.size > 0,
    });
  } catch (err) {
    return NextResponse.json({ error: String(err) }, { status: 500 });
  }
}

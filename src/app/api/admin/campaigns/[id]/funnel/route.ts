import { NextResponse } from "next/server";
import { campaignFunnel, retargetRecipients, getCampaign, type RetargetSegment } from "@/lib/store";
import { errorMessage } from "@/lib/errors";

export const dynamic = "force-dynamic";

const SEGMENTS: RetargetSegment[] = ["sent_not_delivered", "delivered_not_read", "read", "failed"];

// GET — delivery funnel for one campaign, plus retargetable recipients when
// ?segment= is passed (used to prefill a retarget broadcast).
export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const segment = new URL(req.url).searchParams.get("segment") as RetargetSegment | null;
  try {
    const campaign = await getCampaign(id);
    if (!campaign) return NextResponse.json({ error: "Campaign not found" }, { status: 404 });
    const funnel = await campaignFunnel(id);
    if (segment && SEGMENTS.includes(segment)) {
      const recipients = await retargetRecipients(id, segment);
      return NextResponse.json({ funnel, segment, recipients });
    }
    return NextResponse.json({ funnel });
  } catch (err) {
    return NextResponse.json({ error: errorMessage(err) }, { status: 500 });
  }
}

import { NextResponse } from "next/server";
import { featureGate } from "@/lib/featuregate";
import { campaignReplies } from "@/lib/campaignreplies";
import { scoped } from "@/lib/routescope";
import { errorBody } from "@/lib/plainerror";

export const dynamic = "force-dynamic";

// GET — what people replied to this campaign (or History series): each person's
// first reply after it reached them, and a count per button tapped.
export const GET = scoped(async (_req: Request, { params }: { params: Promise<{ id: string }> }) => {
  { const gate = await featureGate("broadcast_insights"); if (gate) return gate; }
  try {
    return NextResponse.json(await campaignReplies(decodeURIComponent((await params).id)));
  } catch (err) {
    return NextResponse.json(errorBody(err), { status: 500 });
  }
});

import { NextResponse } from "next/server";
import { activeCampaigns, searchCampaigns } from "@/lib/campaignpicker";
import { currentUser } from "@/lib/auth";
import { errorMessage } from "@/lib/errors";
import { scoped } from "@/lib/routescope";

export const dynamic = "force-dynamic";

// GET — the campaign picker (campaignpicker.ts): the campaigns in play, or with
// ?q= every campaign whose name matches. This business only.
export const GET = scoped(async (req: Request) => {
  if (!(await currentUser())) return NextResponse.json({ error: "Not signed in" }, { status: 401 });
  const q = (new URL(req.url).searchParams.get("q") ?? "").trim();
  try {
    return NextResponse.json({ campaigns: q ? await searchCampaigns(q) : await activeCampaigns() });
  } catch (err) {
    return NextResponse.json({ error: errorMessage(err) }, { status: 500 });
  }
});

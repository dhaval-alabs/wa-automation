import { NextResponse } from "next/server";
import { listFormResponses } from "@/lib/formresponses";
import { currentUser } from "@/lib/auth";
import { visibleChannelIds } from "@/lib/teams";
import { scoped } from "@/lib/routescope";
import { errorBody } from "@/lib/plainerror";

export const dynamic = "force-dynamic";

// GET — recent WhatsApp form responses (sent / submitted / abandoned).
export const GET = scoped(async (req: Request) => {
  try {
    const limit = parseInt(new URL(req.url).searchParams.get("limit") ?? "100", 10) || 100;
    // Only responses from chats on the viewer's team's numbers (audit WABA-015).
    return NextResponse.json({ responses: await listFormResponses(limit, await visibleChannelIds(await currentUser())) });
  } catch (err) {
    return NextResponse.json({ responses: [], ...errorBody(err) }, { status: 500 });
  }
});

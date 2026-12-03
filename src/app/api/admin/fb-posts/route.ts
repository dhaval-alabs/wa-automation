import { NextResponse } from "next/server";
import { listChannels } from "@/lib/channels";
import { fetchFbPosts } from "@/lib/messenger";
import { requireAdmin } from "@/lib/auth";
import { scoped } from "@/lib/routescope";
import { errorBody } from "@/lib/plainerror";

export const dynamic = "force-dynamic";

// GET — recent Page posts for the rule post-picker. ?channelId=… selects a
// specific connected Facebook Page; otherwise the first active one. Read-only,
// so any logged-in team member (not just admin role) can browse it.
export const GET = scoped(async (req: Request) => {
  if (!(await requireAdmin())) return NextResponse.json({ error: "Sign in required" }, { status: 403 });
  try {
    const channelId = new URL(req.url).searchParams.get("channelId");
    const pages = (await listChannels()).filter(c => c.kind === "messenger" && c.pageId);
    const page = (channelId && pages.find(c => c.id === channelId)) || pages.find(c => c.active) || pages[0];
    if (!page || !page.pageId) return NextResponse.json({ media: [], error: "Connect a Facebook Page first" });
    const { media, error } = await fetchFbPosts({ pageId: page.pageId, token: page.token });
    return NextResponse.json({ media, ...(error ? errorBody(error) : {}), account: page.name });
  } catch (err) {
    return NextResponse.json({ media: [], ...errorBody(err) });
  }
});

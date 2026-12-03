import { NextResponse } from "next/server";
import { listChannels } from "@/lib/channels";
import { fetchIgMedia } from "@/lib/instagram";
import { requireAdmin } from "@/lib/auth";
import { scoped } from "@/lib/routescope";
import { errorBody } from "@/lib/plainerror";

export const dynamic = "force-dynamic";

// GET — recent posts for the rule post-picker. ?channelId=… selects a specific
// connected IG account; otherwise this workspace's first active one. Read-only,
// so any logged-in team member (not just admin role) can browse it.
//
// Both answers come from THIS workspace's accounts only (listChannels is scoped
// to the asking business). A channelId that is not one of them is refused — it
// used to fall through to "the first active Instagram account", which with
// isolation off was any business's, read with that business's token.
export const GET = scoped(async (req: Request) => {
  if (!(await requireAdmin())) return NextResponse.json({ error: "Sign in required" }, { status: 403 });
  try {
    const channelId = new URL(req.url).searchParams.get("channelId");
    const igs = (await listChannels()).filter(c => c.kind === "instagram" && c.igUserId);
    if (channelId && !igs.some(c => c.id === channelId)) {
      return NextResponse.json({ media: [], error: "That Instagram account is not connected to this workspace." }, { status: 404 });
    }
    const ig = (channelId ? igs.find(c => c.id === channelId) : undefined) || igs.find(c => c.active) || igs[0];
    if (!ig || !ig.igUserId) return NextResponse.json({ media: [], error: "Connect an Instagram account first" });
    const { media, error } = await fetchIgMedia({ igUserId: ig.igUserId, token: ig.token });
    // The real reason, in plain words (the raw text stays in errorDetail).
    return NextResponse.json({ media, ...(error ? errorBody(error) : {}), account: ig.name });
  } catch (err) {
    return NextResponse.json({ media: [], ...errorBody(err) });
  }
});

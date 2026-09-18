import { NextResponse } from "next/server";
import { listChannels } from "@/lib/channels";
import { fetchIgMedia } from "@/lib/instagram";
import { requireAdmin } from "@/lib/auth";
import { errorMessage } from "@/lib/errors";
import { scoped } from "@/lib/routescope";

export const dynamic = "force-dynamic";

// GET — recent posts for the rule post-picker. ?channelId=… selects a specific
// connected IG account; otherwise the first active one. Read-only, so any
// logged-in team member (not just admin role) can browse it.
export const GET = scoped(async (req: Request) => {
  if (!(await requireAdmin())) return NextResponse.json({ error: "Sign in required" }, { status: 403 });
  try {
    const channelId = new URL(req.url).searchParams.get("channelId");
    const igs = (await listChannels()).filter(c => c.kind === "instagram" && c.igUserId);
    const ig = (channelId && igs.find(c => c.id === channelId)) || igs.find(c => c.active) || igs[0];
    if (!ig || !ig.igUserId) return NextResponse.json({ media: [], error: "Connect an Instagram account first" });
    const { media, error } = await fetchIgMedia({ igUserId: ig.igUserId, token: ig.token });
    // `error` is passed through verbatim so the picker can state the real
    // reason instead of guessing at a missing permission.
    return NextResponse.json({ media, ...(error ? { error } : {}), account: ig.name });
  } catch (err) {
    return NextResponse.json({ media: [], error: errorMessage(err) });
  }
});

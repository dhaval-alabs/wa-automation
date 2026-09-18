import { NextResponse } from "next/server";
import { getSetting, setSetting } from "@/lib/store";
import { currentUser, requireRoleAdmin } from "@/lib/auth";
import { logActivity } from "@/lib/team";
import { errorMessage } from "@/lib/errors";
import { scoped } from "@/lib/routescope";

export const dynamic = "force-dynamic";

export interface IgCommentRule { enabled: boolean; keyword: string; message: string }
const DEFAULT_RULE: IgCommentRule = { enabled: false, keyword: "", message: "" };

// GET — the comment-to-DM rule for Instagram.
export const GET = scoped(async () => {
  try {
    const rule = await getSetting<IgCommentRule>("ig_comment_dm", DEFAULT_RULE);
    return NextResponse.json({ rule: { ...DEFAULT_RULE, ...rule } });
  } catch (err) {
    return NextResponse.json({ error: errorMessage(err) }, { status: 500 });
  }
});

// POST — save the comment-to-DM rule. When a comment matches `keyword` (or any
// comment if blank) and `enabled`, the webhook sends ONE private reply.
export const POST = scoped(async (req: Request) => {
  if (!(await requireRoleAdmin())) return NextResponse.json({ error: "Admins only" }, { status: 403 });
  let body: Partial<IgCommentRule>;
  try { body = await req.json(); } catch { return NextResponse.json({ error: "Invalid JSON" }, { status: 400 }); }
  try {
    const current = await getSetting<IgCommentRule>("ig_comment_dm", DEFAULT_RULE);
    const merged: IgCommentRule = {
      enabled: body.enabled ?? current.enabled,
      keyword: (body.keyword ?? current.keyword).trim().slice(0, 60),
      message: (body.message ?? current.message).slice(0, 900),   // single block, kept short
    };
    if (merged.enabled && !merged.message.trim()) {
      return NextResponse.json({ error: "Add the DM message to enable comment-to-DM" }, { status: 400 });
    }
    await setSetting("ig_comment_dm", merged);
    logActivity(await currentUser(), "settings.save", "instagram comment-to-DM");
    return NextResponse.json({ rule: merged });
  } catch (err) {
    return NextResponse.json({ error: errorMessage(err) }, { status: 500 });
  }
});

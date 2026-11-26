import { featureGate } from "@/lib/featuregate";
import { NextResponse } from "next/server";
import { listCommentRules, saveCommentRule, deleteCommentRule, checkRuleChannel, RuleChannelError } from "@/lib/igcomments";
import { workspaceId } from "@/lib/workspace";
import { listChannels } from "@/lib/channels";
import { currentUser, requireRoleAdmin } from "@/lib/auth";
import { logActivity } from "@/lib/team";
import { errorMessage } from "@/lib/errors";
import { scoped } from "@/lib/routescope";

export const dynamic = "force-dynamic";

// GET — all comment-to-DM rules.
export const GET = scoped(async () => {
  try {
    return NextResponse.json({ rules: await listCommentRules() });
  } catch (err) {
    return NextResponse.json({ error: errorMessage(err) }, { status: 500 });
  }
});

// POST — create or update a rule.
export const POST = scoped(async (req: Request) => {
  if (!(await requireRoleAdmin())) return NextResponse.json({ error: "Admins only" }, { status: 403 });
  // Plan gate (entitlements.ts): creating and changing need the plan; reading and deleting do not.
  { const gate = await featureGate("comment_rules"); if (gate) return gate; }
  let body: Record<string, unknown>;
  try { body = await req.json(); } catch { return NextResponse.json({ error: "Invalid JSON" }, { status: 400 }); }

  const dmMessage = String(body.dmMessage ?? "").trim();
  if (!dmMessage) return NextResponse.json({ error: "DM message is required" }, { status: 400 });
  const buttonUrl = String(body.buttonUrl ?? "").trim();
  if (buttonUrl && !/^https?:\/\//i.test(buttonUrl)) {
    return NextResponse.json({ error: "Button link must start with http(s)://" }, { status: 400 });
  }
  try {
    // Default the rule to THIS business's connected IG channel when the client
    // doesn't pass one; a channel that is not this business's is refused (400).
    const owner = workspaceId();
    const igChannel = (await listChannels()).find(c => c.kind === "instagram" && c.tenantId === owner);
    const channelId = await checkRuleChannel(typeof body.channelId === "string" ? body.channelId : igChannel?.id ?? null);
    const rule = await saveCommentRule({
      id: typeof body.id === "string" ? body.id : undefined,
      channelId,
      name: String(body.name ?? "").slice(0, 80),
      enabled: body.enabled === undefined ? true : !!body.enabled,
      postId: (body.postId as string | null) || null,
      postCaption: (body.postCaption as string | null) ?? null,
      postPermalink: (body.postPermalink as string | null) ?? null,
      postThumbnail: (body.postThumbnail as string | null) ?? null,
      keyword: String(body.keyword ?? "").slice(0, 60),
      dmMessage: dmMessage.slice(0, 900),
      buttonLabel: String(body.buttonLabel ?? "").slice(0, 20),
      buttonUrl,
      publicReply: String(body.publicReply ?? "").slice(0, 280),
      requireFollow: !!body.requireFollow,
      followPrompt: String(body.followPrompt ?? "").slice(0, 640),
    });
    logActivity(await currentUser(), "settings.save", `ig comment rule "${rule.name || rule.id}"`);
    return NextResponse.json({ rule });
  } catch (err) {
    if (err instanceof RuleChannelError) return NextResponse.json({ error: err.message }, { status: 400 });
    return NextResponse.json({ error: errorMessage(err) }, { status: 500 });
  }
});

// DELETE — remove a rule by id.
export const DELETE = scoped(async (req: Request) => {
  if (!(await requireRoleAdmin())) return NextResponse.json({ error: "Admins only" }, { status: 403 });
  let body: { id?: string };
  try { body = await req.json(); } catch { return NextResponse.json({ error: "Invalid JSON" }, { status: 400 }); }
  if (!body.id) return NextResponse.json({ error: "id required" }, { status: 400 });
  try {
    await deleteCommentRule(body.id);
    logActivity(await currentUser(), "settings.delete", `ig comment rule ${body.id}`);
    return NextResponse.json({ success: true });
  } catch (err) {
    return NextResponse.json({ error: errorMessage(err) }, { status: 500 });
  }
});

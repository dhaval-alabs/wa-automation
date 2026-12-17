import { NextResponse } from "next/server";
import { listConversations, type ConvStatus } from "@/lib/store";
import { currentUser } from "@/lib/auth";
import { visibleChannelIds, resolveChannelScope, purposeChannelIds, narrowToPurpose } from "@/lib/teams";
import { listChannels } from "@/lib/channels";
import { broadcastReplyConversations } from "@/lib/broadcastreplies";
import { conversationsForCampaign } from "@/lib/campaignfilter";
import { stagesByPhone } from "@/lib/pipeline";
import { scoped } from "@/lib/routescope";
import { errorBody } from "@/lib/plainerror";

export const dynamic = "force-dynamic";

// GET — list conversations for the inbox.
//   ?status=active|paused|escalated   status filter (unchanged)
//   ?channelId=<uuid>                 show only this number's chats
//
// The number filter is enforced here, not trusted from the client: a member is
// scoped to their own team's numbers (0073), so asking for someone else's
// number is a 403 rather than a silent fallback to their own — a silent
// fallback looks like the chats disappeared.
export const GET = scoped(async (req: Request) => {
  const user = await currentUser();
  if (!user) return NextResponse.json({ error: "Not signed in" }, { status: 401 });
  const url = new URL(req.url);
  const status = url.searchParams.get("status") as ConvStatus | null;
  const requested = url.searchParams.get("channelId");
  try {
    const allowed = await visibleChannelIds(user);
    const scope = resolveChannelScope(allowed, requested);
    if (scope.denied) {
      return NextResponse.json({ error: "That number belongs to another team" }, { status: 403 });
    }
    // order:"activity" — the inbox is ranked by the last message in EITHER
    // direction. Ranking on inbound alone pushed every chat we had replied to
    // but not heard back from below the 150-row page.
    const onlyRaw = url.searchParams.get("only");
    const only = onlyRaw === "needs_reply" || onlyRaw === "escalated" || onlyRaw === "bot_off" || onlyRaw === "ai_replied" ? onlyRaw : null;
    // A view by purpose (counsellors' chats, broadcast replies, website chat)
    // is applied AFTER the person's own scope, so it can only narrow it.
    const purposeRaw = url.searchParams.get("purpose");
    const purpose = purposeRaw === "counsellors" || purposeRaw === "broadcast" || purposeRaw === "website" ? purposeRaw : null;
    const ids = purpose ? narrowToPurpose(scope.ids, purposeChannelIds(await listChannels(), purpose)) : scope.ids;
    // "Broadcast replies" is people who got a broadcast and wrote after it, not
    // every chat on a shared number (broadcastreplies.ts).
    // A campaign: the chats of everyone it went out to (campaignfilter.ts),
    // still inside the person's scope and the view above.
    const campaign = url.searchParams.get("campaign");
    // The search box covers every chat in scope, not just the loaded page
    // (convsearch.ts). The campaign and broadcast views still filter in the
    // browser; they are already narrowed to one campaign's people.
    const search = (url.searchParams.get("search") ?? "").trim().slice(0, 80) || null;
    const conversations = campaign
      ? await conversationsForCampaign(campaign, { channelIds: ids, status, only, limit: 150, repliedOnly: url.searchParams.get("replied") === "1" })
      : purpose === "broadcast"
        ? await broadcastReplyConversations({ channelIds: ids, status, only, limit: 150 })
        : await listConversations({ status, limit: 150, channelIds: ids, order: "activity", only, search });
    // Pipeline stage per chat, so the inbox shows WHERE each lead is, not just
    // which number it came in on. One batched query for the whole page —
    // best-effort, because a missing pipeline table must not blank the inbox.
    const stages = await stagesByPhone(conversations.map(c => c.phone)).catch(() => ({}));
    return NextResponse.json({ conversations, stages, scopedToTeam: user.team ?? null });
  } catch (err) {
    return NextResponse.json(errorBody(err), { status: 500 });
  }
});

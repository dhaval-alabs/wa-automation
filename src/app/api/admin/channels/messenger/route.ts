import { NextResponse } from "next/server";
import { saveMessengerChannel, getChannel, subscribePageToApp, derivePageToken, resolvePageId, claimForConnect } from "@/lib/channels";
import { currentUser, requireRoleAdmin } from "@/lib/auth";
import { logActivity } from "@/lib/team";
import { errorMessage } from "@/lib/errors";
import { scoped } from "@/lib/routescope";

export const dynamic = "force-dynamic";

const mask = (t: string) => (t.length > 8 ? `${t.slice(0, 4)}…${t.slice(-4)}` : "••••");

// POST — create/update a Facebook Messenger channel. Leave token blank on edit to
// keep the current one. Body: { id?, name, pageId, token?, agentId?, kbTag?, active?, isDefault? }
export const POST = scoped(async (req: Request) => {
  if (!(await requireRoleAdmin())) return NextResponse.json({ error: "Admins only" }, { status: 403 });
  let body: { id?: string; name?: string; pageId?: string; token?: string; agentId?: string | null; kbTag?: string | null; active?: boolean; isDefault?: boolean };
  try { body = await req.json(); } catch { return NextResponse.json({ error: "Invalid JSON" }, { status: 400 }); }
  if (!body.name?.trim() || !body.pageId?.trim()) {
    return NextResponse.json({ error: "name and Facebook Page id are required" }, { status: 400 });
  }
  try {
    // Editing by id: only this workspace's own channel (getChannel is scoped
    // to the asking business).
    const existing = body.id ? await getChannel(body.id) : null;
    if (body.id && !existing) return NextResponse.json({ error: "Channel not found" }, { status: 404 });
    let token = (body.token ?? "").trim();
    if ((!token || token.includes("…")) && existing) token = existing.token;
    if (!token) return NextResponse.json({ error: "Page access token is required" }, { status: 400 });
    // Upgrade a pasted user / system-user token to the PAGE's own token — page
    // endpoints reject anything else with (#210). No-op when a real Page token
    // was pasted; also self-heals channels saved with the wrong token earlier.
    const pageToken = await derivePageToken(body.pageId!, token);
    if (pageToken) token = pageToken;
    // Trust the (now page-scoped) token's own /me over whatever id was pasted
    // in — inbound webhooks match page_id EXACTLY, so a stale/wrong value here
    // silently drops every message (sends keep working, masking the problem).
    const typedPageId = body.pageId!.trim();
    const resolvedPage = await resolvePageId(token);
    const pageId = resolvedPage.id || typedPageId;
    // Another workspace's Page is refused, never re-pointed at this one.
    const claim = await claimForConnect("messenger", [pageId]);
    if (!claim.ok) return NextResponse.json({ error: claim.error }, { status: claim.status });
    const saved = await saveMessengerChannel({
      id: body.id, name: body.name!, pageId,
      token, agentId: body.agentId ?? null, kbTag: body.kbTag ?? null, active: body.active, isDefault: body.isDefault,
    });
    // Subscribe the Page to the app — without this Meta never delivers a single
    // message event, which is exactly why a portal-added Page "didn't work".
    const webhook = await subscribePageToApp(saved.pageId ?? pageId, token);
    const idCorrected = !!resolvedPage.id && resolvedPage.id !== typedPageId;
    logActivity(await currentUser(), "channel.save", `${saved.name} (Messenger ${saved.pageId}) — webhook ${webhook.ok ? "subscribed" : `FAILED: ${webhook.detail}`}${idCorrected ? ` — page id corrected from ${typedPageId} to Meta's canonical id` : ""}`);
    return NextResponse.json({ success: true, channel: { ...saved, token: mask(saved.token) }, webhook, idCorrected });
  } catch (err) {
    return NextResponse.json({ error: `${errorMessage(err)} — make sure migrations 0039_channels_messenger_webchat.sql and 0054_channel_kb.sql are applied` }, { status: 500 });
  }
});

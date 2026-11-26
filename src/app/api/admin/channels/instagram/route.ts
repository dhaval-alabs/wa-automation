import { NextResponse } from "next/server";
import { saveInstagramChannel, getChannel, subscribeIgToApp, resolveIgAccountId, claimForConnect } from "@/lib/channels";
import { currentUser, requireRoleAdmin } from "@/lib/auth";
import { logActivity } from "@/lib/team";
import { errorMessage } from "@/lib/errors";
import { scoped } from "@/lib/routescope";

export const dynamic = "force-dynamic";

const mask = (t: string) => (t.length > 8 ? `${t.slice(0, 4)}…${t.slice(-4)}` : "••••");

// POST — create/update an Instagram channel. Leave token blank on edit to keep it.
// Body: { id?, name, igUserId, pageId?, token?, agentId?, kbTag?, active?, isDefault? }
export const POST = scoped(async (req: Request) => {
  if (!(await requireRoleAdmin())) return NextResponse.json({ error: "Admins only" }, { status: 403 });
  let body: { id?: string; name?: string; igUserId?: string; pageId?: string; token?: string; agentId?: string | null; kbTag?: string | null; active?: boolean; isDefault?: boolean };
  try { body = await req.json(); } catch { return NextResponse.json({ error: "Invalid JSON" }, { status: 400 }); }
  if (!body.name?.trim() || !body.igUserId?.trim()) {
    return NextResponse.json({ error: "name and Instagram account id are required" }, { status: 400 });
  }
  try {
    // Editing by id: only this workspace's own channel (getChannel is scoped
    // to the asking business).
    const existing = body.id ? await getChannel(body.id) : null;
    if (body.id && !existing) return NextResponse.json({ error: "Channel not found" }, { status: 404 });
    let token = (body.token ?? "").trim();
    if ((!token || token.includes("…")) && existing) token = existing.token;
    if (!token) return NextResponse.json({ error: "Access token is required" }, { status: 400 });
    // Trust Graph's own answer for the account id over whatever was pasted in —
    // inbound webhooks match on this id EXACTLY, so a stale/wrong value here
    // silently drops every DM/comment (sends keep working, masking the problem).
    const typedIgUserId = body.igUserId!.trim();
    const resolved = await resolveIgAccountId(token);
    const igUserId = resolved.id || typedIgUserId;
    // Another workspace's account is refused, never re-pointed at this one.
    const claim = await claimForConnect("instagram", [igUserId, resolved.appScopedId]);
    if (!claim.ok) return NextResponse.json({ error: claim.error }, { status: claim.status });
    const saved = await saveInstagramChannel({
      id: body.id, name: body.name!, igUserId, pageId: body.pageId ?? null,
      token, agentId: body.agentId ?? null, kbTag: body.kbTag ?? null, active: body.active, isDefault: body.isDefault,
    });
    // Subscribe the IG account to the app — without this Meta never delivers
    // DM/comment events for a freshly added account.
    const webhook = await subscribeIgToApp(saved.igUserId ?? igUserId, token);
    const idCorrected = !!resolved.id && resolved.id !== typedIgUserId;
    logActivity(await currentUser(), "channel.save", `${saved.name} (IG ${saved.igUserId}) — webhook ${webhook.ok ? "subscribed" : `FAILED: ${webhook.detail}`}${idCorrected ? ` — account id corrected from ${typedIgUserId} to Meta's canonical id` : ""}`);
    return NextResponse.json({ success: true, channel: { ...saved, token: mask(saved.token) }, webhook, idCorrected });
  } catch (err) {
    return NextResponse.json({ error: `${errorMessage(err)} — make sure migrations 0019_instagram_channel.sql and 0054_channel_kb.sql are applied` }, { status: 500 });
  }
});

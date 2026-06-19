import { NextResponse } from "next/server";
import { saveMessengerChannel, getChannel } from "@/lib/channels";
import { currentUser, requireRoleAdmin } from "@/lib/auth";
import { logActivity } from "@/lib/team";
import { errorMessage } from "@/lib/errors";

export const dynamic = "force-dynamic";

const mask = (t: string) => (t.length > 8 ? `${t.slice(0, 4)}…${t.slice(-4)}` : "••••");

// POST — create/update a Facebook Messenger channel. Leave token blank on edit to
// keep the current one. Body: { id?, name, pageId, token?, agentId?, active?, isDefault? }
export async function POST(req: Request) {
  if (!(await requireRoleAdmin())) return NextResponse.json({ error: "Admins only" }, { status: 403 });
  let body: { id?: string; name?: string; pageId?: string; token?: string; agentId?: string | null; active?: boolean; isDefault?: boolean };
  try { body = await req.json(); } catch { return NextResponse.json({ error: "Invalid JSON" }, { status: 400 }); }
  if (!body.name?.trim() || !body.pageId?.trim()) {
    return NextResponse.json({ error: "name and Facebook Page id are required" }, { status: 400 });
  }
  try {
    let token = (body.token ?? "").trim();
    if ((!token || token.includes("…")) && body.id) {
      const existing = await getChannel(body.id);
      if (!existing) return NextResponse.json({ error: "Channel not found" }, { status: 404 });
      token = existing.token;
    }
    if (!token) return NextResponse.json({ error: "Page access token is required" }, { status: 400 });
    const saved = await saveMessengerChannel({
      id: body.id, name: body.name!, pageId: body.pageId!,
      token, agentId: body.agentId ?? null, active: body.active, isDefault: body.isDefault,
    });
    logActivity(await currentUser(), "channel.save", `${saved.name} (Messenger ${saved.pageId})`);
    return NextResponse.json({ success: true, channel: { ...saved, token: mask(saved.token) } });
  } catch (err) {
    return NextResponse.json({ error: `${errorMessage(err)} — make sure migration 0039_channels_messenger_webchat.sql is applied` }, { status: 500 });
  }
}

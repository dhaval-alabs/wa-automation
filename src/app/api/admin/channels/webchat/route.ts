import { NextResponse } from "next/server";
import { saveWebchatChannel, type WebchatConfig } from "@/lib/channels";
import { currentUser, requireRoleAdmin } from "@/lib/auth";
import { logActivity } from "@/lib/team";
import { errorMessage } from "@/lib/errors";
import { scoped } from "@/lib/routescope";

export const dynamic = "force-dynamic";

// POST — create/update a website web-chat channel. The public site_key is minted
// on create and returned so the UI can show the embed snippet (it is not a secret
// — it's meant to live in a public <script> tag).
export const POST = scoped(async (req: Request) => {
  if (!(await requireRoleAdmin())) return NextResponse.json({ error: "Admins only" }, { status: 403 });
  let body: { id?: string; name?: string; allowedOrigins?: string[] | string; agentId?: string | null; kbTag?: string | null; active?: boolean; widgetConfig?: WebchatConfig };
  try { body = await req.json(); } catch { return NextResponse.json({ error: "Invalid JSON" }, { status: 400 }); }
  if (!body.name?.trim()) return NextResponse.json({ error: "name is required" }, { status: 400 });
  // Accept origins as an array or a comma/newline-separated string.
  const origins = Array.isArray(body.allowedOrigins)
    ? body.allowedOrigins
    : String(body.allowedOrigins ?? "").split(/[\n,]/);
  try {
    const saved = await saveWebchatChannel({
      id: body.id, name: body.name!, allowedOrigins: origins,
      agentId: body.agentId ?? null, kbTag: body.kbTag ?? null, active: body.active, widgetConfig: body.widgetConfig,
    });
    logActivity(await currentUser(), "channel.save", `web chat: ${saved.name}`);
    return NextResponse.json({ success: true, channel: saved });
  } catch (err) {
    return NextResponse.json({ error: `${errorMessage(err)} — make sure migrations 0039_channels_messenger_webchat.sql and 0054_channel_kb.sql are applied` }, { status: 500 });
  }
});

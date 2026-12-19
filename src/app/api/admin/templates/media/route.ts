export const maxDuration = 60;
import { NextResponse } from "next/server";
import { uploadSampleMedia } from "@/lib/whatsapp";
import { getChannel } from "@/lib/channels";
import { templateManager, templateNumberRefusal, NOT_A_MANAGER } from "@/lib/templateaccess";
import { scoped } from "@/lib/routescope";
import { errorBody } from "@/lib/plainerror";

export const dynamic = "force-dynamic";

const MAX_BYTES = 16 * 1024 * 1024; // Meta caps video/document samples at 16 MB
const ALLOWED = new Set([
  "image/jpeg", "image/png",
  "video/mp4", "video/3gpp",
  "application/pdf",
]);

// POST multipart { file } — uploads a SAMPLE media file to Meta's resumable
// upload API and returns the header_handle used in template submissions.
// This is the sample reviewers see; the real broadcast media is supplied
// per-send via a URL.
//
// Same access level as /api/admin/templates: this exists only to feed that
// flow a header_handle, so it must not be reachable by anyone who couldn't
// reach templates itself — this had NO check at all until this fix.
export const POST = scoped(async (req: Request) => {
  // Same people as /api/admin/templates (templateaccess.ts): admins, and the
  // ops team on its own numbers.
  const manager = await templateManager();
  if (!manager) return NextResponse.json({ error: NOT_A_MANAGER }, { status: 403 });
  try {
    const form = await req.formData();
    const file = form.get("file");
    if (!file || typeof file === "string") return NextResponse.json({ error: "No file" }, { status: 400 });
    const f = file as File;
    if (!ALLOWED.has(f.type)) return NextResponse.json({ error: `Unsupported type ${f.type || "unknown"} — use JPEG/PNG, MP4, or PDF` }, { status: 400 });
    if (f.size > MAX_BYTES) return NextResponse.json({ error: "File too large (max 16 MB)" }, { status: 400 });
    // The number's own account, and only this workspace's: an id of another
    // business's number is "not found" (getChannel is scoped), never a silent
    // fall back to some other account's token.
    const channelId = (form.get("channelId") as string) || null;
    { const no = await templateNumberRefusal(manager, channelId); if (no) return NextResponse.json({ error: no }, { status: 403 }); }
    const channel = channelId ? (await getChannel(channelId)) ?? undefined : undefined;
    if (channelId && !channel) return NextResponse.json({ error: "That number is not connected to this workspace." }, { status: 404 });
    const r = await uploadSampleMedia({ bytes: await f.arrayBuffer(), mime: f.type }, channel);
    if (r.error) return NextResponse.json({ ...errorBody(r.error) }, { status: 502 });
    return NextResponse.json({ handle: r.handle });
  } catch (err) {
    return NextResponse.json({ ...errorBody(err) }, { status: 500 });
  }
});

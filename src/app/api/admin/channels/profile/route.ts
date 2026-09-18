export const maxDuration = 60;
import { NextResponse } from "next/server";
import { requireRoleAdmin, currentUser } from "@/lib/auth";
import { getBusinessProfile, updateBusinessProfile, setProfilePicture, type BusinessProfile } from "@/lib/whatsapp";
import { credsFor } from "@/lib/channels";
import { logActivity } from "@/lib/team";
import { errorMessage } from "@/lib/errors";
import { adoptProfile } from "@/lib/profileguard";
import { scoped } from "@/lib/routescope";

export const dynamic = "force-dynamic";

const MAX_PHOTO = 5 * 1024 * 1024;   // 5 MB — Meta caps profile photos well under this
const PHOTO_TYPES = new Set(["image/jpeg", "image/png"]);

// GET ?channelId= — the connected number's current business profile.
// requireRoleAdmin, not requireAdmin: the client only ever calls this from
// ChannelsManager, itself rendered only for `isAdmin` — channel management
// (including WhatsApp's public business identity) is admin-only by design,
// which this only used to enforce as a hidden component, not a real gate.
export const GET = scoped(async (req: Request) => {
  if (!(await requireRoleAdmin())) return NextResponse.json({ error: "Admins only" }, { status: 403 });
  try {
    const channel = await credsFor(new URL(req.url).searchParams.get("channelId"));
    const r = await getBusinessProfile(channel);
    if (r.error) return NextResponse.json({ profile: null, notice: r.error });
    return NextResponse.json({ profile: r.profile });
  } catch (err) {
    return NextResponse.json({ profile: null, notice: errorMessage(err) });
  }
});

// POST — JSON body updates the text fields; multipart (file) sets the photo.
//   JSON:      { channelId?, about?, address?, description?, email?, vertical?, websites? }
//   multipart: { channelId?, file }
export const POST = scoped(async (req: Request) => {
  if (!(await requireRoleAdmin())) return NextResponse.json({ error: "Admins only" }, { status: 403 });
  const ctype = req.headers.get("content-type") || "";
  try {
    if (ctype.includes("multipart/form-data")) {
      const form = await req.formData();
      const file = form.get("file");
      if (!file || typeof file === "string") return NextResponse.json({ error: "No file" }, { status: 400 });
      const f = file as File;
      if (!PHOTO_TYPES.has(f.type)) return NextResponse.json({ error: "Use a JPEG or PNG image" }, { status: 400 });
      if (f.size > MAX_PHOTO) return NextResponse.json({ error: "Image too large (max 5 MB)" }, { status: 400 });
      const channel = await credsFor((form.get("channelId") as string) || null);
      const r = await setProfilePicture({ bytes: await f.arrayBuffer(), mime: f.type }, channel);
      if (!r.success) return NextResponse.json({ error: r.error }, { status: 502 });
      // Move the tamper baseline with our own edit, or the health sweep would
      // report this deliberate change as a hijack an hour from now.
      await adoptProfile(channel?.phoneId ?? "", (await getBusinessProfile(channel)).profile);
      logActivity(await currentUser(), "channel.profile", "updated photo");
      return NextResponse.json({ success: true });
    }

    const body = (await req.json()) as BusinessProfile & { channelId?: string | null };
    const channel = await credsFor(body.channelId ?? null);
    const fields: BusinessProfile = {
      about: body.about, address: body.address, description: body.description,
      email: body.email, vertical: body.vertical, websites: body.websites,
    };
    const r = await updateBusinessProfile(fields, channel);
    if (!r.success) return NextResponse.json({ error: r.error }, { status: 502 });
    await adoptProfile(channel?.phoneId ?? "", (await getBusinessProfile(channel)).profile);
    logActivity(await currentUser(), "channel.profile", "updated profile");
    return NextResponse.json({ success: true });
  } catch (err) {
    return NextResponse.json({ error: errorMessage(err) }, { status: 500 });
  }
});

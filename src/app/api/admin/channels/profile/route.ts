export const maxDuration = 60;
import { NextResponse } from "next/server";
import { requireRoleAdmin, currentUser } from "@/lib/auth";
import { getBusinessProfile, updateBusinessProfile, setProfilePicture, type BusinessProfile } from "@/lib/whatsapp";
import { credsFor, getChannel, type ChannelCreds } from "@/lib/channels";
import { getDisplayName, requestDisplayName, applyDisplayName } from "@/lib/displayname";
import { logActivity } from "@/lib/team";
import { adoptProfile } from "@/lib/profileguard";
import { scoped } from "@/lib/routescope";
import { errorBody, plainError } from "@/lib/plainerror";

export const dynamic = "force-dynamic";

const MAX_PHOTO = 5 * 1024 * 1024;   // 5 MB — Meta caps profile photos well under this

const NOT_HERE = "That number is not connected to this workspace.";

/**
 * The number a request names, from THIS workspace only. No id = the main
 * number (undefined → env, which platformcreds.ts allows the company alone).
 * An id that is not this workspace's resolves to null and the caller refuses —
 * it used to be read with whichever business's token the id belonged to.
 */
async function ownNumber(id: string | null | undefined): Promise<ChannelCreds | undefined | null> {
  if (!id) return undefined;
  return (await credsFor(id)) ?? null;
}
const PHOTO_TYPES = new Set(["image/jpeg", "image/png"]);

// GET ?channelId= — the connected number's current business profile.
// requireRoleAdmin, not requireAdmin: the client only ever calls this from
// ChannelsManager, itself rendered only for `isAdmin` — channel management
// (including WhatsApp's public business identity) is admin-only by design,
// which this only used to enforce as a hidden component, not a real gate.
export const GET = scoped(async (req: Request) => {
  if (!(await requireRoleAdmin())) return NextResponse.json({ error: "Admins only" }, { status: 403 });
  try {
    const id = new URL(req.url).searchParams.get("channelId");
    const channel = await ownNumber(id);
    if (channel === null) return NextResponse.json({ profile: null, error: NOT_HERE }, { status: 404 });
    const [r, dn, full] = await Promise.all([
      getBusinessProfile(channel),
      getDisplayName(channel).catch(err => ({ error: plainError(err) })),
      id ? getChannel(id) : Promise.resolve(null),
    ]);
    // The name shows even when the profile can't be read, and vice versa.
    const displayName = "error" in dn ? null : { ...dn, onPhoneApp: !!full?.coex };
    if (r.error) return NextResponse.json({ profile: null, notice: plainError(r.error), displayName });
    return NextResponse.json({ profile: r.profile, displayName });
  } catch (err) {
    return NextResponse.json({ profile: null, notice: plainError(err) });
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
      const channel = await ownNumber((form.get("channelId") as string) || null);
      if (channel === null) return NextResponse.json({ error: NOT_HERE }, { status: 404 });
      const r = await setProfilePicture({ bytes: await f.arrayBuffer(), mime: f.type }, channel);
      if (!r.success) return NextResponse.json({ ...errorBody(r.error) }, { status: 502 });
      // Move the tamper baseline with our own edit, or the health sweep would
      // report this deliberate change as a hijack an hour from now.
      await adoptProfile(channel?.phoneId ?? "", (await getBusinessProfile(channel)).profile);
      logActivity(await currentUser(), "channel.profile", "updated photo");
      return NextResponse.json({ success: true });
    }

    const body = (await req.json()) as BusinessProfile & { channelId?: string | null; action?: string; displayName?: string; pin?: string };
    const channel = await ownNumber(body.channelId ?? null);
    if (channel === null) return NextResponse.json({ error: NOT_HERE }, { status: 404 });

    // Display name: Meta reviews the request; once approved, the number is
    // re-registered with its two-step PIN for the name to show. The PIN goes to
    // Meta in that one call and is never logged or stored.
    if (body.action === "requestDisplayName") {
      const name = (body.displayName ?? "").trim().replace(/\s+/g, " ");
      const r = await requestDisplayName(name, channel);
      if (!r.ok) return NextResponse.json({ ...errorBody(r.error) }, { status: r.error.startsWith("A display name") ? 400 : 502 });
      logActivity(await currentUser(), "channel.displayname", `requested "${name}"`);
      return NextResponse.json({ success: true });
    }
    if (body.action === "applyDisplayName") {
      const full = body.channelId ? await getChannel(body.channelId) : null;
      if (full?.coex) return NextResponse.json({ error: "This number is also on the WhatsApp Business app. Re-registering it here would disconnect the app; the approved name applies from the app instead." }, { status: 409 });
      const dn = await getDisplayName(channel);
      if ("error" in dn) return NextResponse.json({ ...errorBody(dn.error) }, { status: 502 });
      if (!dn.canApply) return NextResponse.json({ error: "There is no approved name waiting to be applied." }, { status: 409 });
      const r = await applyDisplayName(String(body.pin ?? ""), channel);
      if (!r.ok) return NextResponse.json({ ...errorBody(r.error) }, { status: r.error.includes("6 digits") ? 400 : 502 });
      logActivity(await currentUser(), "channel.displayname", "applied the approved name");
      return NextResponse.json({ success: true });
    }

    const fields: BusinessProfile = {
      about: body.about, address: body.address, description: body.description,
      email: body.email, vertical: body.vertical, websites: body.websites,
    };
    const r = await updateBusinessProfile(fields, channel);
    if (!r.success) return NextResponse.json({ ...errorBody(r.error) }, { status: 502 });
    await adoptProfile(channel?.phoneId ?? "", (await getBusinessProfile(channel)).profile);
    logActivity(await currentUser(), "channel.profile", "updated profile");
    return NextResponse.json({ success: true });
  } catch (err) {
    return NextResponse.json(errorBody(err), { status: 500 });
  }
});

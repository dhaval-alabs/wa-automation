import { NextResponse } from "next/server";
import { currentUser } from "@/lib/auth";
import { scoped } from "@/lib/routescope";
import { db } from "@/lib/supabase";
import { backendFor, type BackendName } from "@/lib/mediastore";
import { cleanProfile, ownMediaSha, PHOTO_MAX_BYTES, PHOTO_TYPES } from "@/lib/profile";

export const dynamic = "force-dynamic";

// Your profile: the name, job title and photo you set for yourself (16 Dec 2026).
//
// Who is being read or edited comes from the session alone: the row whose email
// is the signed-in person's, in their business (db() scopes wa_users). Nothing
// in the request can point this at somebody else.
//
// The server-only owner account (ADMIN_USER) has no wa_users row. It is shown
// read-only and never given one: a row would be a second way to sign in as it.

const NO_ROW = "This account is set up on the server, so it has no profile to edit here.";
const NO_PHOTOS_YET = "Profile photos switch on after a database update. Your name and job title can be saved now.";
const BAD_PHOTO = "Upload the photo again from this screen. Only a JPG, PNG or WebP photo you upload here, up to 2 MB, can be used.";

// PostgREST (PGRST204) or Postgres (42703): the column isn't there yet (0137).
const missingColumn = (e: { code?: string; message?: string } | null) =>
  !!e && (e.code === "PGRST204" || e.code === "42703" || /avatar_url/.test(e.message ?? ""));

export const GET = scoped(async () => {
  const user = await currentUser();
  if (!user) return NextResponse.json({ error: "Please sign in again." }, { status: 401 });
  const email = user.email.toLowerCase();
  const { data: row } = await db().from("wa_users").select("*").eq("email", email).maybeSingle();
  if (!row) return NextResponse.json({ email, name: user.name || email, title: "", avatarUrl: null, editable: false, note: NO_ROW });
  return NextResponse.json({
    email,
    name: (row.name as string) || email,
    title: (row.title as string) ?? "",
    avatarUrl: (row.avatar_url as string | null | undefined) ?? null,
    editable: true,
  });
});

export const PATCH = scoped(async (req: Request) => {
  const user = await currentUser();
  if (!user) return NextResponse.json({ error: "Please sign in again." }, { status: 401 });
  const body = await req.json().catch(() => ({})) as Record<string, unknown>;

  const cleaned = cleanProfile({ name: body.name, title: body.title });
  if (!cleaned.ok) return NextResponse.json({ error: cleaned.error }, { status: 400 });
  const update: Record<string, unknown> = {};
  if (cleaned.name !== undefined) update.name = cleaned.name;
  if (cleaned.title !== undefined) update.title = cleaned.title;

  if ("avatarUrl" in body) {
    if (body.avatarUrl === null) update.avatar_url = null;
    else {
      // Only a photo this business stored through Mindbird, looked up in the
      // storage record; the saved link is rebuilt from that record.
      const sha = ownMediaSha(body.avatarUrl, user.tenantId);
      if (!sha) return NextResponse.json({ error: BAD_PHOTO }, { status: 400 });
      const { data: file } = await db().from("wa_media_files").select("path, backend, mime, bytes").eq("sha256", sha).maybeSingle();
      const where = file ? backendFor(file.backend as BackendName) : null;
      if (!file || !where || !PHOTO_TYPES.includes(String(file.mime)) || Number(file.bytes) > PHOTO_MAX_BYTES) {
        return NextResponse.json({ error: BAD_PHOTO }, { status: 400 });
      }
      update.avatar_url = where.publicUrl(file.path as string);
    }
  }
  if (!Object.keys(update).length) return NextResponse.json({ ok: true });

  const { data, error } = await db().from("wa_users").update(update).eq("email", user.email.toLowerCase()).select("id");
  if (error) {
    if ("avatar_url" in update && missingColumn(error)) return NextResponse.json({ error: NO_PHOTOS_YET }, { status: 503 });
    console.error("[profile] save failed", error.code);
    return NextResponse.json({ error: "Your profile couldn't be saved just now. Try again in a minute." }, { status: 500 });
  }
  if (!data?.length) return NextResponse.json({ error: NO_ROW }, { status: 409 });
  return NextResponse.json({ ok: true, avatarUrl: update.avatar_url });
});

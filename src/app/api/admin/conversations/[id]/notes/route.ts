import { NextResponse } from "next/server";
import { getConversation, listConversationNotes, addConversationNote, deleteConversationNote, NOTE_MAX } from "@/lib/store";
import { currentUser } from "@/lib/auth";
import { visibleChannelIds, canSeeConversation } from "@/lib/teams";
import { logActivity } from "@/lib/team";
import { errorMessage } from "@/lib/errors";
import { scoped } from "@/lib/routescope";

export const dynamic = "force-dynamic";

// Private team notes on one conversation (store.ts, migration 0116).
//   GET               the notes, oldest first
//   POST { body }     add one, as the signed-in person
//   DELETE ?noteId=   remove one — its author's own, or any for an admin
//
// The same team scope as the chat itself: a note on a chat you cannot open is
// a note you cannot read or write. The activity log records that a note was
// added or removed, never what it said.

type Ctx = { params: Promise<{ id: string }> };

type Access =
  | { ok: false; res: NextResponse }
  | { ok: true; user: NonNullable<Awaited<ReturnType<typeof currentUser>>>; id: string };

async function access(ctx: Ctx): Promise<Access> {
  const user = await currentUser();
  if (!user) return { ok: false, res: NextResponse.json({ error: "Not signed in" }, { status: 401 }) };
  const { id } = await ctx.params;
  const conv = await getConversation(id);
  if (!conv || !canSeeConversation(await visibleChannelIds(user), conv.channelId ?? null)) {
    return { ok: false, res: NextResponse.json({ error: "Not found" }, { status: 404 }) };
  }
  return { ok: true, user, id };
}

export const GET = scoped(async (_req: Request, ctx: Ctx) => {
  const a = await access(ctx);
  if (!a.ok) return a.res;
  // `viewer` lets the panel offer Delete only where it would succeed.
  return NextResponse.json({ notes: await listConversationNotes(a.id), viewer: { email: a.user.email, isAdmin: a.user.role === "admin" } });
});

export const POST = scoped(async (req: Request, ctx: Ctx) => {
  const a = await access(ctx);
  if (!a.ok) return a.res;
  let body: { body?: unknown };
  try { body = await req.json(); } catch { return NextResponse.json({ error: "Invalid JSON" }, { status: 400 }); }
  const text = typeof body.body === "string" ? body.body.trim() : "";
  if (!text) return NextResponse.json({ error: "A note needs some text." }, { status: 400 });
  if (text.length > NOTE_MAX) return NextResponse.json({ error: `Keep a note under ${NOTE_MAX} characters.` }, { status: 400 });
  try {
    const note = await addConversationNote(a.id, { email: a.user.email, name: a.user.name }, text);
    logActivity(a.user, "note.add", `conversation ${a.id}`);
    return NextResponse.json({ note });
  } catch (err) {
    return NextResponse.json({ error: errorMessage(err) }, { status: 500 });
  }
});

export const DELETE = scoped(async (req: Request, ctx: Ctx) => {
  const a = await access(ctx);
  if (!a.ok) return a.res;
  const noteId = new URL(req.url).searchParams.get("noteId") ?? "";
  if (!noteId) return NextResponse.json({ error: "noteId is required" }, { status: 400 });
  try {
    const removed = await deleteConversationNote(a.id, noteId, { email: a.user.email, isAdmin: a.user.role === "admin" });
    if (!removed) return NextResponse.json({ error: "Only the person who wrote a note, or an admin, can delete it." }, { status: 403 });
    logActivity(a.user, "note.delete", `conversation ${a.id}`);
    return NextResponse.json({ success: true });
  } catch (err) {
    return NextResponse.json({ error: errorMessage(err) }, { status: 500 });
  }
});

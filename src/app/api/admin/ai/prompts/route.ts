import { NextResponse } from "next/server";
import { listPrompts, savePrompt, deletePrompt } from "@/lib/aihub";
import { errorMessage } from "@/lib/errors";
import { scoped } from "@/lib/routescope";

export const dynamic = "force-dynamic";

export const GET = scoped(async () => {
  try { return NextResponse.json({ prompts: await listPrompts() }); }
  catch (err) { return NextResponse.json({ error: errorMessage(err) }, { status: 500 }); }
});

export const POST = scoped(async (req: Request) => {
  let body: { id?: string; name?: string; prompt?: string; active?: boolean; sort?: number };
  try { body = await req.json(); } catch { return NextResponse.json({ error: "Invalid JSON" }, { status: 400 }); }
  if (!body.name?.trim() || !body.prompt?.trim()) return NextResponse.json({ error: "name and prompt required" }, { status: 400 });
  try {
    await savePrompt({ ...body, name: body.name, prompt: body.prompt });
    return NextResponse.json({ prompts: await listPrompts() });
  } catch (err) { return NextResponse.json({ error: errorMessage(err) }, { status: 500 }); }
});

export const DELETE = scoped(async (req: Request) => {
  let body: { id?: string };
  try { body = await req.json(); } catch { return NextResponse.json({ error: "Invalid JSON" }, { status: 400 }); }
  if (!body.id) return NextResponse.json({ error: "id required" }, { status: 400 });
  try { await deletePrompt(body.id); return NextResponse.json({ success: true }); }
  catch (err) { return NextResponse.json({ error: errorMessage(err) }, { status: 500 }); }
});

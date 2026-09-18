export const maxDuration = 30;
import { NextResponse } from "next/server";
import { transformText } from "@/lib/llm";
import { listPrompts } from "@/lib/aihub";
import { errorMessage } from "@/lib/errors";
import { scoped } from "@/lib/routescope";

export const dynamic = "force-dynamic";

// POST — agent assist: apply an AI prompt to draft text in the inbox composer.
// Body: { promptId, text }
export const POST = scoped(async (req: Request) => {
  let body: { promptId?: string; text?: string };
  try { body = await req.json(); } catch { return NextResponse.json({ error: "Invalid JSON" }, { status: 400 }); }
  const text = body.text?.trim();
  if (!body.promptId || !text) return NextResponse.json({ error: "promptId and text required" }, { status: 400 });
  try {
    const prompt = (await listPrompts(true)).find(p => p.id === body.promptId);
    if (!prompt) return NextResponse.json({ error: "Prompt not found" }, { status: 404 });
    const result = await transformText(prompt.prompt, text);
    return NextResponse.json({ result: result || text });
  } catch (err) {
    return NextResponse.json({ error: errorMessage(err) }, { status: 500 });
  }
});

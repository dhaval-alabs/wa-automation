export const maxDuration = 60;
import { NextResponse } from "next/server";
import { generateReply } from "@/lib/llm";
import { retrieve } from "@/lib/kb";

export const dynamic = "force-dynamic";

// POST — dry-run the assistant on a question WITHOUT sending anything on WhatsApp.
// Runs the full RAG pipeline (embed → retrieve → generate) so the bot can be
// verified in the portal before going live. Body: { question }
export async function POST(req: Request) {
  let body: { question?: string };
  try { body = await req.json(); } catch { return NextResponse.json({ error: "Invalid JSON" }, { status: 400 }); }
  const question = body.question?.trim();
  if (!question) return NextResponse.json({ error: "question required" }, { status: 400 });

  try {
    // Surface the retrieval picture alongside the answer for debuggability.
    const chunks = await retrieve(question, 6).catch(() => []);
    const result = await generateReply([{ role: "user", body: question }]);
    return NextResponse.json({
      reply: result.reply,
      escalate: result.escalate,
      reason: result.reason ?? null,
      usedChunks: result.usedChunks,
      retrieved: chunks.map(c => ({ similarity: Number(c.similarity.toFixed(3)), preview: c.content.slice(0, 160) })),
    });
  } catch (err) {
    return NextResponse.json({ error: err instanceof Error ? err.message : String(err) }, { status: 500 });
  }
}

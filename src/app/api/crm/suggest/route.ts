import { NextResponse } from "next/server";
import { crmAuthorized } from "@/lib/crm";
import { getConversationByPhone, getConvHistory } from "@/lib/store";
import { getChannel, effectiveAgentId, effectiveKbTag } from "@/lib/channels";
import { generateReply } from "@/lib/llm";
import { companyScoped } from "@/lib/routescope";

export const dynamic = "force-dynamic";
export const maxDuration = 60; // LLM call — must outlast Vercel's ~10s default

// POST { phone } — an AI-drafted reply for the agent to review/edit (never sent).
// Grounded in the KB + this lead's conversation, same as the live assistant.
export const POST = companyScoped(async (req: Request) => {
  if (!crmAuthorized(req)) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  let body: { phone?: string };
  try { body = await req.json(); } catch { return NextResponse.json({ error: "Invalid JSON" }, { status: 400 }); }
  const phone = (body.phone ?? "").replace(/\D/g, "");
  if (!phone) return NextResponse.json({ error: "phone required" }, { status: 400 });

  const conv = await getConversationByPhone(phone);
  if (!conv) return NextResponse.json({ error: "No conversation yet" }, { status: 404 });

  try {
    const history = await getConvHistory(conv.id, 20);
    // Match the live bot's resolution (conversation pin → channel default →
    // global) so the drafted reply speaks with the same persona + knowledge.
    const channel = conv.channelId ? await getChannel(conv.channelId) : null;
    const r = await generateReply(history.map(h => ({ role: h.role, body: h.body, mediaUrl: h.mediaUrl, mediaType: h.mediaType })), phone, effectiveAgentId(conv, channel), effectiveKbTag(conv, channel), false, conv.platform);
    return NextResponse.json({ suggestion: r.reply ?? "", escalate: r.escalate });
  } catch (err) {
    const msg = err instanceof Error && /GEMINI_API_KEY/.test(err.message) ? "AI isn't configured." : "Could not draft a reply.";
    return NextResponse.json({ error: msg }, { status: 500 });
  }
});

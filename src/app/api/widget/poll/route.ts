import { NextResponse } from "next/server";
import { getChannelBySiteKey } from "@/lib/channels";
import { webchatConversationFor, getConvMessagesSince } from "@/lib/store";
import { corsHeaders, originAllowed, webchatConvId, validVisitorId } from "@/lib/webchat";
import { rateLimit, clientIp, WIDGET_POLL_PER_IP } from "@/lib/ratelimit";
import { withTenantIfEnabled } from "@/lib/tenantcontext";

export const dynamic = "force-dynamic";

export async function OPTIONS(req: Request) {
  return new NextResponse(null, { status: 204, headers: corsHeaders(req.headers.get("origin")) });
}

// GET — the widget polls for new messages (agent replies, and AI replies it
// didn't already receive inline). Public + cross-origin; secured by the site key
// + origin allowlist. ?since=<ISO> returns only messages after that timestamp.
export async function GET(req: Request) {
  const origin = req.headers.get("origin");
  const cors = corsHeaders(origin);
  const url = new URL(req.url);
  const siteKey = (url.searchParams.get("siteKey") ?? "").trim();
  const visitorId = (url.searchParams.get("visitorId") ?? "").trim();
  const since = url.searchParams.get("since");
  if (!siteKey || !visitorId) return NextResponse.json({ error: "siteKey and visitorId required" }, { status: 400, headers: cors });
  // Poll is the READ side — an id here fetches somebody's chat history, so the
  // same rule applies as on the write side.
  if (!validVisitorId(visitorId)) return NextResponse.json({ error: "visitorId is not valid" }, { status: 400, headers: cors });

  // Looser than the send limit: polling is frequent by design and a poll is a
  // read, where a message is a write plus an LLM turn. This is here to stop a
  // runaway client, not to pace a normal one.
  const gate = await rateLimit(`widget:poll:ip:${clientIp(req)}`, WIDGET_POLL_PER_IP);
  if (!gate.allowed) {
    return NextResponse.json(
      { error: "Polling too fast." },
      { status: 429, headers: { ...cors, "Retry-After": String(gate.retryAfterSec) } },
    );
  }

  const channel = await getChannelBySiteKey(siteKey);
  if (!channel || !channel.active) return NextResponse.json({ error: "Unknown or inactive web-chat key" }, { status: 404, headers: cors });
  if (!originAllowed(origin, channel.allowedOrigins)) return NextResponse.json({ error: "Origin not allowed" }, { status: 403, headers: cors });

  // Scoped to the site key's tenant, AND bound to this widget. The conversation
  // is looked up by an id derived from the visitor id alone, which is a value
  // the browser supplies. A confined client keeps it inside the tenant, but the
  // company (and everyone, with enforcement off) runs unconfined, and a tenant
  // can have several widgets — so the chat must also be this widget's
  // (webchatConversationFor). Someone else's chat reads as no chat at all.
  // The site-key lookup above is unscoped because it is what establishes the
  // tenant.
  return withTenantIfEnabled(channel.tenantId, async () => {
    const { conv } = await webchatConversationFor(webchatConvId(visitorId), channel.id);
    if (!conv) return NextResponse.json({ messages: [] }, { headers: cors });

    const rows = await getConvMessagesSince(conv.id, since);
    // Only the assistant/agent side is interesting to the widget (it already shows
    // the visitor's own messages).
    const messages = rows
      .filter(m => m.role === "assistant")
      .map(m => ({ id: m.id, body: m.body, at: m.createdAt, from: m.source === "agent" ? "agent" : "bot", mediaUrl: m.mediaUrl ?? null, mediaType: m.mediaType ?? null }));
    return NextResponse.json({ messages, status: conv.status }, { headers: cors });
  });
}

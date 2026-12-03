import { NextResponse } from "next/server";
import { requireAdmin } from "@/lib/auth";
import { getAnalytics } from "@/lib/store";
import { generateExecutiveBrief } from "@/lib/llm";
import { parseRange } from "@/lib/analytics-range";
import { scoped } from "@/lib/routescope";
import { errorBody } from "@/lib/plainerror";

export const dynamic = "force-dynamic";
export const maxDuration = 60; // LLM call — must outlast Vercel's ~10s default

const rate = (n: number, d: number) => (d > 0 ? Math.round((n / d) * 100) : 0);

// POST { range? } — an AI brief comparing the latest half of the chosen window
// against the half before it. Follows the dashboard's range picker: a brief that
// describes 30 days while the screen shows all time is worse than no brief.
export const POST = scoped(async (req: Request) => {
  if (!(await requireAdmin())) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const body = await req.json().catch(() => ({}));
  const range = parseRange((body as { range?: unknown }).range);
  const a = await getAnalytics(range);
  const sum = (rows: typeof a.daily) => rows.reduce((s, d) => ({ sent: s.sent + d.sent, delivered: s.delivered + d.delivered, read: s.read + d.read, failed: s.failed + d.failed }), { sent: 0, delivered: 0, read: 0, failed: 0 });
  // Split down the middle. This used to be slice(0,7) vs slice(7) — correct only
  // while the series was always exactly 14 daily buckets. On the 30-day default
  // it compared 7 buckets against 23 and told the model that was week over week,
  // so the brief reported a fabricated trend with total confidence.
  const half = Math.max(1, Math.floor(a.daily.length / 2));
  const prev = sum(a.daily.slice(0, half));
  const cur = sum(a.daily.slice(-half));
  const unit = a.range.granularity === "month" ? "months" : a.range.granularity === "week" ? "weeks" : "days";
  const period = `${half} ${unit}`;
  const deltaPct = prev.sent > 0 ? Math.round(((cur.sent - prev.sent) / prev.sent) * 100) : (cur.sent > 0 ? 100 : 0);
  const optOutRate = rate(a.contacts.optedOut, a.contacts.active + a.contacts.optedOut);
  const escalationRate = rate(a.conversations.escalated, a.conversations.total);

  const lines = [
    `Active contacts: ${a.contacts.active} (opted out: ${a.contacts.optedOut}, opt-out rate ${optOutRate}%)`,
    `Reporting window: ${a.range.short}, compared as the latest ${period} against the ${period} before it`,
    `Messages sent — latest ${period}: ${cur.sent}, previous ${period}: ${prev.sent} (${deltaPct >= 0 ? "+" : ""}${deltaPct}%)`,
    `Latest ${period}: delivery rate ${rate(cur.delivered, cur.sent)}%, read rate ${rate(cur.read, cur.sent)}%, failures ${cur.failed} (${rate(cur.failed, cur.sent + cur.failed)}%)`,
    `Previous ${period}: delivery rate ${rate(prev.delivered, prev.sent)}%, read rate ${rate(prev.read, prev.sent)}%, failures ${prev.failed}`,
    `Replies from customers (${a.range.short}): ${a.messaging.repliedInRange}; AI auto-replies sent (${a.range.short}): ${a.messaging.aiRepliesInRange}`,
    `New contacts (${a.range.short}): ${a.contacts.newInRange}`,
    `Conversations: ${a.conversations.total} total, ${a.conversations.active} active, AI-handled ${a.conversations.botOn}, ${a.conversations.escalated} escalated (${escalationRate}%), ${a.conversations.needsReply} awaiting a reply`,
    `Channels: WhatsApp ${a.conversations.whatsapp} chats, Instagram ${a.conversations.instagram} chats, Facebook Messenger ${a.conversations.messenger} chats, Website live-chat ${a.conversations.webchat} chats`,
    `NOTE: "Messages sent" above counts OUTBOUND BROADCASTS only (WhatsApp template blasts). Website/Instagram/Messenger live chats and inbound replies are NOT broadcasts — measure two-way engagement from replies, AI replies and active conversations, not from broadcast volume.`,
    `Automation: ${a.automation.flowsActive}/${a.automation.flows} chatbot flows active, ${a.automation.sequencesActive}/${a.automation.sequences} drip sequences active, ${a.automation.activeEnrollments} people currently in drips`,
    `Campaigns: ${a.campaigns.total} broadcasts, ${a.campaigns.automations} auto-sends`,
    `Knowledge base: ${a.kb.ready}/${a.kb.documents} documents ready`,
  ].join("\n");

  try {
    const brief = await generateExecutiveBrief(lines);
    return NextResponse.json({ brief, range: a.range, metrics: { cur, prev, deltaPct, optOutRate, escalationRate } });
  } catch (err) {
    const m = err instanceof Error ? err.message : "";
    const msg = /GEMINI_API_KEY/.test(m) ? "AI isn't configured (GEMINI_API_KEY missing)."
      : /AI_BUSY/.test(m) ? "AI is busy right now (model overloaded) — tap Generate to try again."
      : "Could not generate the brief — try again.";
    return NextResponse.json({ ...errorBody(msg) }, { status: /AI_BUSY/.test(m) ? 503 : 500 });
  }
});

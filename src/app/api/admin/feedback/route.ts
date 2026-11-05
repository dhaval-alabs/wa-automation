import { NextResponse } from "next/server";
import { currentUser, isPlatformOwner } from "@/lib/auth";
import { scoped } from "@/lib/routescope";
import {
  shouldAsk, latestFor, repliesSent, workspaceCreatedAt, insertFeedback, updateOwnLatest,
  parseScore, cleanText, reviewUrl, bucketOf,
} from "@/lib/feedback";

export const dynamic = "force-dynamic";

// How the signed-in admin rates Mindbird (lib/feedback.ts).
//
// The business and the person are ALWAYS the session's. Nothing in the body
// can name another workspace or another person's answer.

// GET — should this person be asked now?
export const GET = scoped(async () => {
  const user = await currentUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  try {
    // Cheap checks first: most people are never eligible, and their page load
    // should not pay for two database reads.
    if (user.role !== "admin" || user.impersonating || (await isPlatformOwner())) return NextResponse.json({ ask: false });
    const [born, replies, last] = await Promise.all([
      workspaceCreatedAt(user.tenantId),
      repliesSent(user.tenantId),
      latestFor(user.tenantId, user.email),
    ]);
    const ask = shouldAsk({
      role: user.role, isOwner: false, impersonating: false,
      workspaceCreatedAt: born, replies: replies ?? 0,
      last: last ? { at: last.created_at, answered: last.score !== null } : null,
    });
    return NextResponse.json({ ask, reviewUrl: ask ? reviewUrl() : null });
  } catch {
    // The table isn't there yet (0118), or can't be read: don't ask. A survey
    // is never worth an error on the portal's home screen.
    return NextResponse.json({ ask: false });
  }
});

// POST — { action: "answer", score, comment } | { action: "dismiss" }
//        | { action: "quote", quote, quoteOk } | { action: "reviewed" }
export const POST = scoped(async (req: Request) => {
  const user = await currentUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (user.role !== "admin" || user.impersonating) return NextResponse.json({ error: "Only a workspace admin can answer this." }, { status: 403 });
  let body: Record<string, unknown>;
  try { body = await req.json(); } catch { return NextResponse.json({ error: "Invalid JSON" }, { status: 400 }); }

  try {
    switch (body.action) {
      case "answer": {
        const score = parseScore(body.score);
        if (score === null) return NextResponse.json({ error: "Pick a score from 0 to 10." }, { status: 400 });
        await insertFeedback({ tenantId: user.tenantId, email: user.email, score, comment: cleanText(body.comment) });
        const bucket = bucketOf(score);
        // Only promoters are pointed at a public review page.
        return NextResponse.json({ ok: true, bucket, reviewUrl: bucket === "promoter" ? reviewUrl() : null });
      }
      case "dismiss":
        await insertFeedback({ tenantId: user.tenantId, email: user.email, score: null });
        return NextResponse.json({ ok: true });
      case "quote": {
        const quote = cleanText(body.quote);
        if (!quote) return NextResponse.json({ error: "Write a sentence or two first." }, { status: 400 });
        const ok = await updateOwnLatest(user.tenantId, user.email, { quote, quote_ok: body.quoteOk === true });
        return ok ? NextResponse.json({ ok: true }) : NextResponse.json({ error: "Give a score first." }, { status: 409 });
      }
      case "reviewed": {
        const ok = await updateOwnLatest(user.tenantId, user.email, { review_clicked_at: new Date().toISOString() });
        return NextResponse.json({ ok });
      }
      default:
        return NextResponse.json({ error: "Unknown action" }, { status: 400 });
    }
  } catch {
    return NextResponse.json({ error: "Couldn't save your answer. Please try again in a moment." }, { status: 503 });
  }
});

// Where the browser posts Content-Security-Policy violations.
//
// The policy is report-only (next.config.ts), which means the browser never
// blocks anything and the only evidence a directive is wrong is a line in
// whichever console happens to be open. That is not evidence anybody will see.
// This turns it into a server log line instead, which is the whole point of
// running report-only first: collect for a while, fix what the app genuinely
// needs, then enforce.
//
// ── It is public, so it is treated as hostile ───────────────────────────────
//
// No session, no key — a browser posting a report has neither. That makes it a
// free way to write into somebody's logs, so:
//
//   • rate-limited per address, like the other unauthenticated surfaces
//   • the body is read with a hard cap and parsed defensively
//   • identical violations are collapsed for ten minutes, because one broken
//     directive on a page somebody leaves open reports on every navigation
//   • nothing is written to the database, only to the log
//
// It always answers 204. A report endpoint that argues with the browser is
// pointless — nothing reads the response.

import { NextResponse } from "next/server";
import { clientIp, rateLimit } from "@/lib/ratelimit";

export const dynamic = "force-dynamic";

const NO_CONTENT = new NextResponse(null, { status: 204 });

// Generous: a real violation storm from one visitor is a handful per page
// view, and the deduplication below is what actually keeps the log readable.
const LIMIT = { limit: 60, windowSec: 300 };

// 16KB. A CSP report is a few hundred bytes; anything larger is not one.
const MAX_BYTES = 16 * 1024;

// One line per distinct violation per ten minutes. Module scope, so it is per
// lambda instance — imperfect in the same way as everything else in a
// serverless process, and entirely good enough to stop a loop from filling the
// log with the same sentence.
const recent = new Map<string, number>();
const DEDUP_MS = 600_000;
const DEDUP_MAX = 500;

export async function POST(req: Request): Promise<NextResponse> {
  const gate = await rateLimit(`csp:${clientIp(req)}`, LIMIT);
  if (!gate.allowed) return NO_CONTENT;

  let raw: string;
  try {
    const body = await req.text();
    if (body.length > MAX_BYTES) return NO_CONTENT;
    raw = body;
  } catch {
    return NO_CONTENT;
  }

  let report: Record<string, unknown> | null = null;
  try {
    const parsed = JSON.parse(raw) as { "csp-report"?: Record<string, unknown> };
    // Browsers send {"csp-report": {…}}; the newer Reporting API sends an
    // array of {type, body}. Accept either rather than dropping one silently.
    report = parsed["csp-report"] ?? (Array.isArray(parsed) ? (parsed[0] as { body?: Record<string, unknown> })?.body ?? null : parsed);
  } catch {
    return NO_CONTENT;
  }
  if (!report || typeof report !== "object") return NO_CONTENT;

  const s = (k: string, max = 200) => String(report[k] ?? "").slice(0, max);
  const directive = s("effective-directive") || s("violated-directive") || s("effectiveDirective") || "?";
  const blocked = s("blocked-uri") || s("blockedURL") || "?";
  const doc = s("document-uri") || s("documentURL") || "?";

  const key = `${directive}|${blocked}`;
  const now = Date.now();
  const seen = recent.get(key);
  if (seen && now - seen < DEDUP_MS) return NO_CONTENT;
  if (recent.size > DEDUP_MAX) {
    for (const [k, t] of recent) if (now - t >= DEDUP_MS) recent.delete(k);
    if (recent.size > DEDUP_MAX) recent.clear();
  }
  recent.set(key, now);

  // console.warn, not error: in report-only mode nothing is broken. This is a
  // finding to read on a Tuesday, not a page at 3am.
  console.warn(`[csp] would have blocked ${directive} → ${blocked} (on ${doc})`);
  return NO_CONTENT;
}

// A GET here is somebody poking at the endpoint, not a browser.
export function GET(): NextResponse {
  return NextResponse.json({ error: "Not found" }, { status: 404 });
}

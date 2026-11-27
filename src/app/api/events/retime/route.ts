import { NextResponse } from "next/server";
import { keyScoped } from "@/lib/routescope";
import { apiFailure } from "@/lib/apierror";
import { parseRetime, retimeQueuedSends } from "@/lib/ruleretime";

// POST /api/events/retime — the thing queued messages are about has moved.
// Body: { field: "mc_session_id", value: "<session>", set: { mc_session_at, mc_session_date, … } }
// Re-times this key's business's queued messages about that occasion and fills
// in reminders the new time makes possible (see ruleretime.ts). The business is
// the key's, never the body's; every read and write is filtered to it.
export const POST = keyScoped("events", async (req: Request) => {
  let body: unknown;
  try { body = await req.json(); } catch { return NextResponse.json({ error: "Invalid JSON" }, { status: 400 }); }
  const parsed = parseRetime(body);
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: 400 });
  try {
    return NextResponse.json({ success: true, ...(await retimeQueuedSends(parsed.value)) });
  } catch (err) {
    return apiFailure("events/retime", err);
  }
});

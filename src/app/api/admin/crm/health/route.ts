import { NextResponse } from "next/server";
import { requireAdmin } from "@/lib/auth";
import { crmPushHealth, retryHeldCrmSessions, retryDeadCrmSync } from "@/lib/leadsquared";
import { errorMessage } from "@/lib/errors";
import { scoped } from "@/lib/routescope";

export const dynamic = "force-dynamic";

// GET — is chat data actually reaching LeadSquared right now?
//
// Deliberately separate from /api/admin/system/status, which calls
// lsqHealthCheck() and so makes a 6s HTTP round trip to LeadSquared on every
// request. That is fine for a settings page opened occasionally and far too
// heavy for the Live Chat status bar, which polls while someone works the
// inbox. This reads counters only.
export const GET = scoped(async () => {
  if (!(await requireAdmin())) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  try {
    return NextResponse.json(await crmPushHealth());
  } catch (err) {
    // The bar must never be the reason the inbox looks broken — report the
    // failure as its own state rather than a 500 the UI has to special-case.
    return NextResponse.json({
      configured: true, state: "failing", pending: 0, dead: 0, held: 0,
      lastOkAt: null, lastError: errorMessage(err),
      detail: `Couldn't read the sync status — ${errorMessage(err)}`,
    });
  }
});

// POST { action: "retry" } — release every held conversation, and every push
// that gave up, for immediate retry.
//
// The recovery step after fixing the CRM side. A permanent rejection parks held
// rows 24 hours out, so without this the backlog trickles back over a day even
// though the problem is already fixed.
export const POST = scoped(async (req: Request) => {
  if (!(await requireAdmin())) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  let body: { action?: string };
  try { body = await req.json(); } catch { return NextResponse.json({ error: "Invalid JSON" }, { status: 400 }); }
  if (body.action !== "retry") return NextResponse.json({ error: "Unknown action" }, { status: 400 });
  try {
    const [{ released }, { requeued }] = await Promise.all([retryHeldCrmSessions(), retryDeadCrmSync()]);
    return NextResponse.json({ success: true, released: released + requeued, health: await crmPushHealth() });
  } catch (err) {
    return NextResponse.json({ error: errorMessage(err) }, { status: 500 });
  }
});

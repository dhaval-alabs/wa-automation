import { NextResponse } from "next/server";
import { requireAdmin } from "@/lib/auth";
import { crmPushHealth } from "@/lib/leadsquared";
import { errorMessage } from "@/lib/errors";

export const dynamic = "force-dynamic";

// GET — is chat data actually reaching LeadSquared right now?
//
// Deliberately separate from /api/admin/system/status, which calls
// lsqHealthCheck() and so makes a 6s HTTP round trip to LeadSquared on every
// request. That is fine for a settings page opened occasionally and far too
// heavy for the Live Chat status bar, which polls while someone works the
// inbox. This reads counters only.
export async function GET() {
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
}

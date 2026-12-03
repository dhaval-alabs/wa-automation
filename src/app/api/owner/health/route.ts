export const maxDuration = 60;
import { NextResponse } from "next/server";
import { isPlatformOwner } from "@/lib/auth";
import { runHealthChecks } from "@/lib/health";
import { errorBody } from "@/lib/plainerror";

export const dynamic = "force-dynamic";

// The slow half: live Graph calls, every tenant's numbers. Deliberately its own
// route so Meta being slow or rate-limited can never stop the register and the
// counts from appearing — the board fetches this second and fills in.
//
// Unscoped runHealthChecks() is the cross-tenant call, which is exactly why
// this route is owner-gated and the Settings one passes a tenant.
export async function GET() {
  if (!(await isPlatformOwner())) return NextResponse.json({ error: "Owner only" }, { status: 403 });
  try {
    const checks = await runHealthChecks();
    return NextResponse.json({ checks, checkedAt: new Date().toISOString() });
  } catch (err) {
    // A failure here must read as "could not check", never as "all clear".
    return NextResponse.json({ ...errorBody(err instanceof Error ? err.message : "Health checks failed") }, { status: 500 });
  }
}

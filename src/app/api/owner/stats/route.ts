import { NextResponse } from "next/server";
import { isPlatformOwner } from "@/lib/auth";
import { listTenants } from "@/lib/tenant";
import { tenantStats } from "@/lib/ownerstats";

export const dynamic = "force-dynamic";

// The fast half of the owner board: the register plus database counts. Renders
// immediately, before the live Meta checks come back from /api/owner/health.
//
// Gated here as well as in the owner layout. This route is addressable
// directly, and a layout only protects what renders through it.
export async function GET() {
  if (!(await isPlatformOwner())) return NextResponse.json({ error: "Owner only" }, { status: 403 });
  try {
    const tenants = await listTenants();
    const stats = await Promise.all(tenants.map(async t => ({ ...t, stats: await tenantStats(t.id) })));
    return NextResponse.json({ tenants: stats });
  } catch (err) {
    // The register failing is not "no tenants" — say so, so the board can show
    // an error rather than an empty platform.
    return NextResponse.json({ error: err instanceof Error ? err.message : "Could not read the register" }, { status: 500 });
  }
}

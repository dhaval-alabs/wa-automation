import { NextResponse } from "next/server";
import { isPlatformOwner, currentUser } from "@/lib/auth";
import { getTenant, recordTenantAudit } from "@/lib/tenantadmin";
import { exportTenant } from "@/lib/tenantexport";
import { errorBody } from "@/lib/plainerror";

export const dynamic = "force-dynamic";
export const maxDuration = 300;   // a large tenant's messages take a while

// GET — everything a departing customer may take with them, as one JSON file.
//
// Owner-only, and audited: exporting a business's entire contact list and
// message history is exactly the action that should leave a trace, whether it
// was done on their behalf or not. The audit entry records the row counts, so
// "what did that export actually contain" has an answer later.
//
// Not wrapped in scoped(): cross-tenant by purpose, like every /api/owner route.
export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  if (!(await isPlatformOwner())) return NextResponse.json({ error: "Owner only" }, { status: 403 });
  const { id } = await params;

  const tenant = await getTenant(id).catch(() => null);
  if (!tenant) return NextResponse.json({ error: "No such tenant" }, { status: 404 });

  try {
    const dump = await exportTenant(id);
    const total = dump.manifest.reduce((n, m) => n + m.rows, 0);

    await recordTenantAudit((await currentUser())?.email ?? "", "tenant.export", id, {
      rows: total,
      tables: dump.manifest.map(m => `${m.table}:${m.rows}`),
      failed: dump.errors.map(e => e.table),
    });

    const safeSlug = (tenant.slug || id).replace(/[^a-z0-9-]/gi, "");
    return new NextResponse(JSON.stringify({ tenant: { id, name: tenant.name, slug: tenant.slug }, ...dump }, null, 2), {
      headers: {
        "Content-Type": "application/json; charset=utf-8",
        "Content-Disposition": `attachment; filename="mindbird-${safeSlug}-${dump.exportedAt.slice(0, 10)}.json"`,
        "Cache-Control": "no-store",
      },
    });
  } catch (err) {
    return NextResponse.json({ ...errorBody(err) }, { status: 500 });
  }
}

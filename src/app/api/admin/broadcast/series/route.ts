import { NextResponse } from "next/server";
import { currentUser, requireAdmin } from "@/lib/auth";
import { scoped } from "@/lib/routescope";
import { db } from "@/lib/supabase";
import { pageAll } from "@/lib/pagedselect";

export const dynamic = "force-dynamic";

// GET /api/admin/broadcast/series → { series: ["fee-reminders", …] }
// The History groups this business already has, for the composer's "History"
// choice: a broadcast given a group is folded into that one History entry
// (src/lib/series.ts, 0113). Filtered by the business explicitly, because the
// company runs on the unconfined client and would otherwise see every business's.
export const GET = scoped(async () => {
  if (!(await requireAdmin())) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const tenantId = (await currentUser())?.tenantId;
  if (!tenantId) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  try {
    const rows = await pageAll<{ series: string | null }>(
      () => db().from("wa_campaigns").select("series").eq("tenant_id", tenantId).not("series", "is", null).order("series") as never,
      { label: "series_keys", cap: 20_000 },
    );
    return NextResponse.json({ series: [...new Set(rows.map(r => r.series).filter((s): s is string => !!s))] });
  } catch {
    return NextResponse.json({ series: [] });   // before 0113: no groups yet
  }
});

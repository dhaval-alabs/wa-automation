import { NextResponse } from "next/server";
import { currentUser, requireAdmin } from "@/lib/auth";
import { scoped } from "@/lib/routescope";
import { db } from "@/lib/supabase";
import { creativeForBatches } from "@/lib/creatives";

export const dynamic = "force-dynamic";

// GET /api/admin/creatives/suggest?template=&batchIds=a,b
// The broadcast composer's image: when the chosen batches belong to exactly one
// round of a campaign (its own batch, or the campaign's batch = current round),
// that round's image for the template. The business is the session's; batch ids
// from the browser are only ever looked up inside it.
export const GET = scoped(async (req: Request) => {
  if (!(await requireAdmin())) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const tenantId = (await currentUser())?.tenantId;
  if (!tenantId) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const q = new URL(req.url).searchParams;
  const template = (q.get("template") ?? "").trim();
  const ids = (q.get("batchIds") ?? "").split(",").map(s => s.trim()).filter(Boolean).slice(0, 20);
  if (!template || !ids.length) return NextResponse.json({ suggestion: null });
  try {
    const { data } = await db().from("wa_batches").select("name").eq("tenant_id", tenantId).in("id", ids);
    const names = ((data ?? []) as { name: string }[]).map(b => b.name);
    const chosen = await creativeForBatches(tenantId, names, template);
    return NextResponse.json({
      suggestion: chosen ? { imageUrl: chosen.imageUrl, label: chosen.label ?? chosen.ref, set: chosen.set, fromDefault: chosen.fromDefault } : null,
    });
  } catch {
    // Missing table (0130 not applied) or a read failure: the composer simply asks for an image as before.
    return NextResponse.json({ suggestion: null });
  }
});

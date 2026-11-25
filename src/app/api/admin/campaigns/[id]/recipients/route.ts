import { NextResponse } from "next/server";
import { featureGate } from "@/lib/featuregate";
import { scoped } from "@/lib/routescope";
import { requireAdmin } from "@/lib/auth";
import { scopeFor } from "@/lib/campaignscope";
import { collapseRecipients, loadLogRows, pageRecipients, recipientsCsv } from "@/lib/campaignrecipients";
import { errorMessage } from "@/lib/errors";

export const dynamic = "force-dynamic";

// GET /api/admin/campaigns/<id or series:key>/recipients?status=&q=&offset=&limit=
//     ?format=csv → every matching person as a CSV download.
// One row per person: their best status, when it was sent, delivered and read,
// and for a failure what it means and what to do.
export const GET = scoped(async (req: Request, { params }: { params: Promise<{ id: string }> }) => {
  if (!(await requireAdmin())) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  { const gate = await featureGate("broadcast_insights"); if (gate) return gate; }
  const { id } = await params;
  const u = new URL(req.url).searchParams;
  try {
    const scope = await scopeFor(decodeURIComponent(id));
    if (!scope) return NextResponse.json({ error: "Campaign not found" }, { status: 404 });
    const all = collapseRecipients(await loadLogRows(scope.ids));
    if (u.get("format") === "csv") {
      const { rows } = pageRecipients(all, { status: u.get("status"), q: u.get("q"), offset: 0, limit: Number.MAX_SAFE_INTEGER });
      const name = (scope.info.name || "campaign").replace(/[^\w.-]+/g, "-").slice(0, 60);
      return new NextResponse(recipientsCsv(rows), {
        headers: { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="${name}-recipients.csv"` },
      });
    }
    return NextResponse.json(pageRecipients(all, {
      status: u.get("status"), q: u.get("q"),
      offset: Number(u.get("offset")) || 0, limit: Number(u.get("limit")) || 50,
    }));
  } catch (err) {
    return NextResponse.json({ error: errorMessage(err) }, { status: 500 });
  }
});

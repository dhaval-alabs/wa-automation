import { NextResponse } from "next/server";
import { featureGate } from "@/lib/featuregate";
import { scoped } from "@/lib/routescope";
import { requireAdmin, currentUser } from "@/lib/auth";
import { logActivity } from "@/lib/team";
import { scopeFor } from "@/lib/campaignscope";
import { collapseRecipients, loadLogRows, pageRecipients, recipientsCsv, withMeaning } from "@/lib/campaignrecipients";
import { errorBody } from "@/lib/plainerror";

export const dynamic = "force-dynamic";

// GET /api/admin/campaigns/<id or series:key>/recipients?status=&q=&offset=&limit=
//     ?format=csv → every matching person as a CSV download.
// One row per person: their best status as one word (Waiting / Sent / Delivered /
// Read / Failed / Skipped), what that means, and when it was sent, delivered and read.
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
      const { rows } = pageRecipients(all, { status: u.get("status"), q: u.get("q"), everyone: true });
      const name = (scope.info.name || "campaign").replace(/[^\w.-]+/g, "-").slice(0, 60);
      const now = Date.now();
      logActivity(await currentUser(), "campaign.recipients.export", `downloaded ${rows.length} recipient${rows.length === 1 ? "" : "s"} of "${(scope.info.name || "a campaign").slice(0, 80)}"`);
      return new NextResponse(recipientsCsv(rows.map(r => withMeaning(r, now))), {
        headers: { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="${name}-recipients.csv"` },
      });
    }
    const page = pageRecipients(all, {
      status: u.get("status"), q: u.get("q"),
      offset: Number(u.get("offset")) || 0, limit: Number(u.get("limit")) || 50,
    });
    const now = Date.now();
    return NextResponse.json({ ...page, rows: page.rows.map(r => withMeaning(r, now)) });
  } catch (err) {
    return NextResponse.json(errorBody(err), { status: 500 });
  }
});

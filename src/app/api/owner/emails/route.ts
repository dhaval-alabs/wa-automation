import { NextResponse } from "next/server";
import { isPlatformOwner } from "@/lib/auth";
import { listEmails, emailStatus, deliveryTrackingOff, type EmailKind, type EmailStatus } from "@/lib/emaillog";

export const dynamic = "force-dynamic";

const KINDS = ["login_code", "verify", "password_reset", "onboarding", "alert", "campaign", "other"];
const STATUSES = ["failed", "bounced", "complained", "opened", "delivered", "sent"];

// GET /api/owner/emails — every message the platform sent, and what became of it.
export async function GET(req: Request) {
  if (!(await isPlatformOwner())) return NextResponse.json({ error: "Owner only" }, { status: 403 });

  const u = new URL(req.url).searchParams;
  const kindRaw = (u.get("kind") ?? "").trim();
  const statusRaw = (u.get("status") ?? "").trim();

  const { rows, total } = await listEmails({
    limit: Math.min(Math.max(Number(u.get("limit")) || 50, 1), 200),
    kind: KINDS.includes(kindRaw) ? (kindRaw as EmailKind) : null,
    status: STATUSES.includes(statusRaw) ? (statusRaw as EmailStatus) : null,
    search: u.get("search"),
  });

  const withStatus = rows.map(r => ({ ...r, status: emailStatus(r) }));
  const count = (s: EmailStatus) => withStatus.filter(r => r.status === s).length;

  return NextResponse.json({
    rows: withStatus,
    total,
    // Counted over the rows RETURNED, not the whole table, and the page says
    // so. A tile that silently describes a different population than the list
    // beneath it is worse than no tile.
    tiles: {
      shown: withStatus.length,
      delivered: count("delivered") + count("opened"),
      opened: count("opened"),
      failed: count("failed") + count("bounced"),
    },
    trackingOff: deliveryTrackingOff(),
  });
}

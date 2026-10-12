import { NextResponse } from "next/server";
import { requireRoleAdmin } from "@/lib/auth";
import { readInbound, diagnose, INBOUND_PROBES } from "@/lib/inboundprobe";
import { scoped } from "@/lib/routescope";

export const dynamic = "force-dynamic";

// "Is LeadSquared actually calling us, and what are we telling it?"
//
// Answers in one request what previously took a day of changing something in
// somebody else's console and watching an empty table. Admin-only: the samples
// name the fields an integration sends, which is not something every portal
// member needs to see.
export const GET = scoped(async () => {
  if (!(await requireRoleAdmin())) return NextResponse.json({ error: "Admins only" }, { status: 403 });

  const [lsqWebhook, rnrNudge] = await Promise.all([
    readInbound(INBOUND_PROBES.lsqWebhook),
    readInbound(INBOUND_PROBES.rnrNudge),
  ]);

  return NextResponse.json({
    // The sentence first, because that is what somebody opening this needs.
    summary: {
      stageWebhook: diagnose(lsqWebhook),
      sendWhatsAppButton: diagnose(rnrNudge),
    },
    lsqWebhook,
    rnrNudge,
  });
});

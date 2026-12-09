export const maxDuration = 300;
import { featureGate } from "@/lib/featuregate";
import { NextResponse } from "next/server";
import { requireRoleAdmin, currentUser } from "@/lib/auth";
import { fetchLeads, type LeadCond } from "@/lib/leadsquared";
import { getSequence, enroll } from "@/lib/sequences";
import { optoutSet } from "@/lib/store";
import { logActivity } from "@/lib/team";
import { scoped } from "@/lib/routescope";
import { errorBody } from "@/lib/plainerror";

export const dynamic = "force-dynamic";

const last10 = (p: string) => p.replace(/\D/g, "").slice(-10);

// POST { action: "preview" | "enroll", conditions: LeadCond[], sequenceId?, max? }
//   preview → { count, scanned, truncated, sample[] }   (no enrollment)
//   enroll  → pulls matching LeadSquared leads and enrolls them into the drip
export const POST = scoped(async (req: Request) => {
  if (!(await requireRoleAdmin())) return NextResponse.json({ error: "Admins only" }, { status: 403 });
  { const gate = await featureGate("integrations"); if (gate) return gate; }
  let body: { action?: string; conditions?: LeadCond[]; sequenceId?: string; max?: number };
  try { body = await req.json(); } catch { return NextResponse.json({ error: "Invalid JSON" }, { status: 400 }); }
  const conditions = (body.conditions ?? []).filter(c => c?.field?.trim() && c?.value?.trim());
  if (!conditions.length) return NextResponse.json({ error: "Add at least one condition." }, { status: 400 });
  const max = Math.min(Math.max(body.max ?? 2000, 1), 5000);

  const r = await fetchLeads(conditions, max);
  if (r.error) return NextResponse.json({ ...errorBody(r.error) }, { status: 502 });

  if (body.action === "preview") {
    return NextResponse.json({ count: r.leads.length, scanned: r.scanned, truncated: r.truncated, sample: r.leads.slice(0, 5).map(l => l.name || l.phone) });
  }

  // Enroll.
  if (!body.sequenceId) return NextResponse.json({ error: "sequenceId required" }, { status: 400 });
  const seq = await getSequence(body.sequenceId);
  if (!seq) return NextResponse.json({ error: "Sequence not found" }, { status: 404 });

  // Unreadable opt-out list → stop, never "nobody opted out" (audit WABA-005).
  const optout = await optoutSet().catch(() => null);
  if (!optout) return NextResponse.json({ error: "Couldn't check who has opted out. Nothing was sent. Try again in a minute." }, { status: 503 });
  let enrolled = 0, skippedOptout = 0, skippedLane = 0;
  let laneReason: string | undefined;
  for (const lead of r.leads) {
    if (optout.has(last10(lead.phone))) { skippedOptout++; continue; }
    try {
      // enroll() refuses a lead in the other lane. Counting a refusal as an
      // enrolment would report a campaign that reached nobody as a success,
      // which is the one number an operator acts on.
      const res = await enroll(seq.id, { phone: lead.phone, platform: seq.platform, restart: true });
      if (res.enrolled) enrolled++;
      else { skippedLane++; laneReason ??= res.reason; }
    } catch { /* skip individual failures */ }
  }
  logActivity(await currentUser(), "lsq.drip", `${enrolled} → ${seq.name}`);
  return NextResponse.json({ success: true, enrolled, skippedOptout, ...(skippedLane ? { skippedLane, laneReason } : {}), matched: r.leads.length, truncated: r.truncated });
});

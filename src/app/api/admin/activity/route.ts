import { featureGate } from "@/lib/featuregate";
import { NextResponse } from "next/server";
import { requireRoleAdmin } from "@/lib/auth";
import { listActivity } from "@/lib/team";
import { scoped } from "@/lib/routescope";

export const dynamic = "force-dynamic";

// GET ?limit=200 — recent team activity, newest first. Admin-only.
export const GET = scoped(async (req: Request) => {
  if (!(await requireRoleAdmin())) return NextResponse.json({ error: "Admins only" }, { status: 403 });
  // The activity log is a Scale feature (entitlements.ts).
  { const gate = await featureGate("audit"); if (gate) return gate; }
  const limit = parseInt(new URL(req.url).searchParams.get("limit") ?? "200", 10) || 200;
  return NextResponse.json({ activity: await listActivity(limit) });
});

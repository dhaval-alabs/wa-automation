import { featureGate } from "@/lib/featuregate";
import { NextResponse } from "next/server";
import { requireRoleAdmin, currentUser } from "@/lib/auth";
import { getLeadWelcome, setLeadWelcome, type LeadWelcome } from "@/lib/leadwelcome";
import { logActivity } from "@/lib/team";
import { scoped } from "@/lib/routescope";

export const dynamic = "force-dynamic";

// GET — the landing-page → WhatsApp welcome automation config (Sequences tab panel).
export const GET = scoped(async () => {
  return NextResponse.json({ config: await getLeadWelcome() });
});

// POST — save the config. Admins only.
export const POST = scoped(async (req: Request) => {
  if (!(await requireRoleAdmin())) return NextResponse.json({ error: "Admins only" }, { status: 403 });
  // Plan gate (entitlements.ts): creating and changing need the plan; reading and deleting do not.
  { const gate = await featureGate("drips"); if (gate) return gate; }
  let body: Partial<LeadWelcome>;
  try { body = await req.json(); } catch { return NextResponse.json({ error: "Invalid JSON" }, { status: 400 }); }
  if (body.enabled && (!body.templateName?.trim() || !body.flowId?.trim())) {
    return NextResponse.json({ error: "Pick an approved template and a flow before turning this on." }, { status: 400 });
  }
  const config = await setLeadWelcome(body);
  logActivity(await currentUser(), "leadwelcome.save", config.enabled ? `on · ${config.templateName}` : "off");
  return NextResponse.json({ config });
});

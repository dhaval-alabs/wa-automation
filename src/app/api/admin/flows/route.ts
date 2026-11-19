import { countGate, tenantRowCount } from "@/lib/featuregate";
import { NextResponse } from "next/server";
import { listFlows, createFlow } from "@/lib/flowengine";
import { errorMessage } from "@/lib/errors";
import { scoped } from "@/lib/routescope";

export const dynamic = "force-dynamic";

// GET — all flows (builder list view).
export const GET = scoped(async () => {
  try {
    return NextResponse.json({ flows: await listFlows() });
  } catch (err) {
    return NextResponse.json({ error: errorMessage(err) }, { status: 500 });
  }
});

// POST — create an empty flow. Body: { name }
export const POST = scoped(async (req: Request) => {
  let body: { name?: string };
  try { body = await req.json(); } catch { return NextResponse.json({ error: "Invalid JSON" }, { status: 400 }); }
  const name = body.name?.trim();
  if (!name) return NextResponse.json({ error: "name required" }, { status: 400 });
  // Plan limit on how many chatbot flows a business may have (Inbox 2, Growth 25).
  const full = await countGate("flows", await tenantRowCount("wa_flows"));
  if (full) return full;
  try {
    return NextResponse.json({ flow: await createFlow(name) });
  } catch (err) {
    return NextResponse.json({ error: errorMessage(err) }, { status: 500 });
  }
});

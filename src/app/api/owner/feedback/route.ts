import { NextResponse } from "next/server";
import { isPlatformOwner } from "@/lib/auth";
import { listTenants } from "@/lib/tenant";
import { feedbackReport } from "@/lib/feedback";
import { errorBody } from "@/lib/plainerror";

export const dynamic = "force-dynamic";

// Every business's rating of Mindbird (lib/feedback.ts). Cross-business by
// design, so owner-gated here as well as by the owner layout: the route is
// addressable directly.
export async function GET() {
  if (!(await isPlatformOwner())) return NextResponse.json({ error: "Owner only" }, { status: 403 });
  try {
    const names = new Map((await listTenants()).map(t => [t.id, t.name]));
    return NextResponse.json({ ...(await feedbackReport(names)), checkedAt: new Date().toISOString() });
  } catch (err) {
    return NextResponse.json({ ...errorBody(err instanceof Error ? err.message : "Could not read feedback") }, { status: 500 });
  }
}

import { featureGate } from "@/lib/featuregate";
import { NextResponse } from "next/server";
import { requireRoleAdmin } from "@/lib/auth";
import { askData } from "@/lib/askdata";
import { scoped } from "@/lib/routescope";
import { errorBody } from "@/lib/plainerror";

export const dynamic = "force-dynamic";
export const maxDuration = 60; // up to five model rounds, each with a count

// POST { question } → { answer, steps }
//
// Admins only. The counts span every number in the workspace, and members are
// confined to their team's numbers everywhere else (teams.ts); a member-safe
// version would have to thread that scope through every tool.
export const POST = scoped(async (req: Request) => {
  if (!(await requireRoleAdmin())) return NextResponse.json({ error: "Admins only" }, { status: 403 });
  // Plan gate (entitlements.ts): creating and changing need the plan; reading and deleting do not.
  { const gate = await featureGate("ai_assist"); if (gate) return gate; }
  let body: { question?: string };
  try { body = await req.json(); } catch { return NextResponse.json({ error: "Invalid JSON" }, { status: 400 }); }
  try {
    return NextResponse.json(await askData(body.question ?? ""));
  } catch (err) {
    const m = err instanceof Error ? err.message : "";
    const msg = /GEMINI_API_KEY/.test(m) ? "AI isn't configured (GEMINI_API_KEY missing)."
      : /budget/i.test(m) ? m
      : m || "Could not answer that — try again.";
    return NextResponse.json({ ...errorBody(msg) }, { status: 400 });
  }
});

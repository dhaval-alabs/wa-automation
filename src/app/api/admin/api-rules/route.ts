import { featureGate, countGate, tenantRowCount } from "@/lib/featuregate";
import { NextResponse } from "next/server";
import { listRules, saveRule, setRuleActive, deleteRule, type ApiRule } from "@/lib/apirules";
import { currentUser, requireRoleAdmin } from "@/lib/auth";
import { logActivity } from "@/lib/team";
import { errorMessage } from "@/lib/errors";
import { scoped } from "@/lib/routescope";
import { errorBody } from "@/lib/plainerror";

export const dynamic = "force-dynamic";

export const GET = scoped(async () => {
  try {
    return NextResponse.json({ rules: await listRules() });
  } catch (err) {
    // Migration 0012 not applied yet — let the UI render with a notice.
    return NextResponse.json({ rules: [], notice: `API rules unavailable: ${errorMessage(err)}` });
  }
});

// POST — create/update a rule, or toggle with { id, active }.
export const POST = scoped(async (req: Request) => {
  if (!(await requireRoleAdmin())) return NextResponse.json({ error: "Only an admin can change this." }, { status: 403 });
  // Plan gate (entitlements.ts): creating and changing need the plan; reading and deleting do not.
  { const gate = await featureGate("rules"); if (gate) return gate; }
  let body: Partial<ApiRule> & { name?: string; eventKey?: string; templateName?: string };
  try { body = await req.json(); } catch { return NextResponse.json({ error: "Invalid JSON" }, { status: 400 }); }
  try {
    if (body.id && typeof body.active === "boolean" && !body.name) {
      await setRuleActive(body.id, body.active);
      logActivity(await currentUser(), "rule.toggle", `${body.id} → ${body.active ? "active" : "inactive"}`);
      return NextResponse.json({ success: true });
    }
    if (!body.name?.trim() || !body.eventKey?.trim() || !body.templateName?.trim()) {
      return NextResponse.json({ error: "name, eventKey and templateName are required" }, { status: 400 });
    }
    // "From campaign creatives" with no campaign would save as a rule with no
    // image, and then never send for an image template. Say so now instead.
    if (body.headerImageMode === "creative" && !/^[a-z0-9][a-z0-9_-]{0,39}$/.test(String(body.creativeSet ?? "").trim())) {
      return NextResponse.json({ error: "Name the campaign whose creatives this rule uses (lowercase letters, digits, - or _)." }, { status: 400 });
    }
    if (!body.id) {
      const full = await countGate("rules", await tenantRowCount("wa_api_rules"));
      if (full) return full;
    }
    const rule = await saveRule(body as Parameters<typeof saveRule>[0]);
    logActivity(await currentUser(), "rule.save", `${rule.name} (${rule.eventKey})`);
    return NextResponse.json({ success: true, rule });
  } catch (err) {
    return NextResponse.json(errorBody(err), { status: 500 });
  }
});

export const DELETE = scoped(async (req: Request) => {
  if (!(await requireRoleAdmin())) return NextResponse.json({ error: "Only an admin can change this." }, { status: 403 });
  let body: { id?: string };
  try { body = await req.json(); } catch { return NextResponse.json({ error: "Invalid JSON" }, { status: 400 }); }
  if (!body.id) return NextResponse.json({ error: "id required" }, { status: 400 });
  try {
    await deleteRule(body.id);
    logActivity(await currentUser(), "rule.delete", body.id);
    return NextResponse.json({ success: true });
  } catch (err) {
    return NextResponse.json(errorBody(err), { status: 500 });
  }
});

// Route-side plan gates. Server only (reads the session's business).
//
//   const gate = await featureGate("drips"); if (gate) return gate;
//   const full = await countGate("flows", currentCount); if (full) return full;
//
// 402 Payment Required with a sentence for the person, and which plan unlocks it.
// No business on the request = refused (fail closed); admin routes never get
// here without one (routescope.ts).

import { NextResponse } from "next/server";
import { callerTenantId } from "./tenantstore";
import { serviceDb } from "./supabase";
import { entitlementsFor, featureRefusal, countRefusal, FEATURE_PLAN, type Feature, type CountKind, type Entitlements } from "./entitlements";

export async function callerEntitlements(): Promise<Entitlements | null> {
  const tenantId = callerTenantId();
  return tenantId ? entitlementsFor(tenantId) : null;
}

export async function featureGate(feature: Feature, tenantId?: string | null): Promise<NextResponse | null> {
  const id = tenantId ?? callerTenantId();
  if (!id) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const ent = await entitlementsFor(id);
  if (ent.features.has(feature)) return null;
  return NextResponse.json({ error: featureRefusal(feature), upgrade: { feature, plan: FEATURE_PLAN[feature] } }, { status: 402 });
}

export async function countGate(kind: CountKind, current: number, tenantId?: string | null): Promise<NextResponse | null> {
  const id = tenantId ?? callerTenantId();
  if (!id) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const problem = countRefusal(await entitlementsFor(id), kind, current);
  return problem ? NextResponse.json({ error: problem, upgrade: { limit: kind } }, { status: 402 }) : null;
}

/**
 * How many rows this business has in a table, for the count limits. Filters
 * by the business explicitly (serviceDb), because db() is only confined when
 * tenant isolation is switched on. Fails closed: an unreadable count is treated
 * as "at the limit" by returning Infinity.
 */
export async function tenantRowCount(table: string, eq: Record<string, unknown> = {}, tenantId?: string | null): Promise<number> {
  const id = tenantId ?? callerTenantId();
  if (!id) return Infinity;
  try {
    let q = serviceDb().from(table).select("*", { count: "exact", head: true }).eq("tenant_id", id);
    for (const [k, v] of Object.entries(eq)) q = q.eq(k, v);
    const { count, error } = await q;
    return error ? Infinity : (count ?? 0);
  } catch { return Infinity; }
}

/**
 * How many more people a TRIAL business may broadcast to, or null when there is
 * no cap (any paid plan, our own account). Counted from every send record the
 * business has; fails closed to 0 when the count cannot be read.
 */
export async function trialRecipientsLeft(tenantId: string | null): Promise<number | null> {
  if (!tenantId) return 0;
  const ent = await entitlementsFor(tenantId);
  if (ent.trialRecipientCap === null) return null;
  const used = await tenantRowCount("wa_send_log", {}, tenantId);
  return Number.isFinite(used) ? Math.max(0, ent.trialRecipientCap - used) : 0;
}

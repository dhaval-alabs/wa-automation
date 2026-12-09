import { NextResponse } from "next/server";
import { isPlatformOwner, currentUser } from "@/lib/auth";
import { getTenant, updateTenant, listTenantAudit, type TenantPatch } from "@/lib/tenantadmin";
import { tenantStats } from "@/lib/ownerstats";
import { errorBody } from "@/lib/plainerror";

export const dynamic = "force-dynamic";

// One tenant: what it is now, and everything the owner has done to it.

export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  if (!(await isPlatformOwner())) return NextResponse.json({ error: "Owner only" }, { status: 403 });
  const { id } = await params;
  try {
    const tenant = await getTenant(id);
    if (!tenant) return NextResponse.json({ error: "No such tenant" }, { status: 404 });
    const [stats, audit] = await Promise.all([tenantStats(id), listTenantAudit(id, 50)]);
    return NextResponse.json({ tenant, stats, audit });
  } catch (err) {
    return NextResponse.json({ ...errorBody(String(err instanceof Error ? err.message : err)) }, { status: 500 });
  }
}

// Only these may be changed. The slug is absent deliberately: it is a permanent
// public identifier, so renaming it is a migration rather than an edit.
const FIELDS = ["name", "status", "plan", "trialEndsAt", "renewsAt", "graceUntil", "gstin", "notes"] as const;

export async function PATCH(req: Request, { params }: { params: Promise<{ id: string }> }) {
  if (!(await isPlatformOwner())) return NextResponse.json({ error: "Owner only" }, { status: 403 });
  const { id } = await params;
  const actor = (await currentUser())?.email ?? "";

  let body: Record<string, unknown>;
  try { body = await req.json(); } catch { return NextResponse.json({ error: "Invalid JSON" }, { status: 400 }); }

  // Allow-list rather than passing the body through, so an unknown key is
  // refused instead of being silently dropped — a caller that sent `slug` or
  // misspelled a field should be told, not left believing it applied.
  const unknown = Object.keys(body).filter(k => !(FIELDS as readonly string[]).includes(k));
  if (unknown.length) {
    return NextResponse.json({ error: `Cannot change: ${unknown.join(", ")}` }, { status: 400 });
  }

  const patch: TenantPatch = {};
  for (const f of FIELDS) if (f in body) (patch as Record<string, unknown>)[f] = body[f];

  try {
    const tenant = await updateTenant(id, patch, actor);
    return NextResponse.json({ tenant });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (/No such tenant/i.test(message)) return NextResponse.json({ ...errorBody(message) }, { status: 404 });
    const bad = /cannot be suspended|Unknown status|Unknown plan|required|too long/i.test(message);
    return NextResponse.json({ ...errorBody(message) }, { status: bad ? 400 : 500 });
  }
}

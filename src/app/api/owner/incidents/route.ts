import { NextResponse } from "next/server";
import { isPlatformOwner, currentUser } from "@/lib/auth";
import { recordTenantAudit } from "@/lib/tenantadmin";
import { errorBody } from "@/lib/plainerror";
import { DUTIES, changeIncident, listIncidents, newIncident, startIncident, type DutyState } from "@/lib/incidents";

export const dynamic = "force-dynamic";

// Security incidents and their reporting clocks (lib/incidents.ts). Owner only,
// checked here as well as by the owner layout. Every change is also written to
// the owner audit trail.
//
// GET                                   → { incidents, duties }
// POST { start: {...} }                 → start one
// POST { id, duty: key, state }         → mark a step reported / not needed / pending
// POST { id, note }                     → add a dated note
// POST { id, close: true }              → close it

export async function GET() {
  if (!(await isPlatformOwner())) return NextResponse.json({ error: "Owner only" }, { status: 403 });
  try {
    return NextResponse.json({ incidents: await listIncidents(), duties: DUTIES });
  } catch (e) {
    return NextResponse.json(errorBody(e instanceof Error ? e.message : String(e)), { status: 500 });
  }
}

export async function POST(req: Request) {
  if (!(await isPlatformOwner())) return NextResponse.json({ error: "Owner only" }, { status: 403 });
  const by = (await currentUser())?.email ?? "";
  let body: { start?: Record<string, unknown>; id?: unknown; duty?: unknown; state?: unknown; note?: unknown; close?: unknown };
  try { body = await req.json(); } catch { return NextResponse.json({ error: "Invalid JSON" }, { status: 400 }); }

  try {
    if (body.start) {
      const v = newIncident(body.start, by);
      if (!v.ok) return NextResponse.json({ error: v.error }, { status: 400 });
      const incidents = await startIncident(v.value);
      await recordTenantAudit(by, "incident.start", null, { id: v.value.id, title: v.value.title, noticedAt: v.value.noticedAt });
      return NextResponse.json({ incidents, duties: DUTIES });
    }
    const id = typeof body.id === "string" ? body.id : "";
    if (!id) return NextResponse.json({ error: "Which incident?" }, { status: 400 });
    let r;
    if (typeof body.duty === "string") {
      const state = body.state === "reported" || body.state === "not_needed" || body.state === "pending" ? (body.state as DutyState) : null;
      if (!state) return NextResponse.json({ error: "Say whether it was reported or isn't needed." }, { status: 400 });
      r = await changeIncident(id, by, { kind: "duty", key: body.duty, state });
    } else if (typeof body.note === "string") {
      r = await changeIncident(id, by, { kind: "note", text: body.note });
    } else if (body.close === true) {
      r = await changeIncident(id, by, { kind: "close" });
    } else {
      return NextResponse.json({ error: "Nothing to change." }, { status: 400 });
    }
    if (typeof r === "string") return NextResponse.json({ error: r }, { status: 400 });
    await recordTenantAudit(by, "incident.update", null, { id, duty: body.duty ?? null, state: body.state ?? null, note: typeof body.note === "string" ? body.note.slice(0, 200) : null, close: body.close === true });
    return NextResponse.json({ incidents: r, duties: DUTIES });
  } catch (e) {
    return NextResponse.json(errorBody(e instanceof Error ? e.message : String(e)), { status: 500 });
  }
}

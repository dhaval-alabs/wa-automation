export const maxDuration = 30;
import { NextResponse } from "next/server";
import { constEq } from "@/lib/apiauth";
import { parseLsqWebhook } from "@/lib/lsqwebhook";
import { applyLsqLead } from "@/lib/lsqapply";
import { withTenantIfEnabled } from "@/lib/tenantcontext";
import { COMPANY_TENANT_ID } from "@/lib/tenant";

export const dynamic = "force-dynamic";

// LeadSquared → portal webhook (Phase 4 of the counselor workflow). Configure
// LSQ Automations (Lead Created / Owner Changed / Stage Changed) with a Webhook
// action posting here — see docs/lsq-webhooks.md for the exact payload to paste.
//
// What one event does, driven by whichever fields are present:
//   • upserts the contact (so the lead exists in the portal BEFORE any message)
//   • stores lsq_lead_id / lsq_stage / lsq_owner as contact attributes
//   • owner email matching a portal team member → the lead's WhatsApp
//     conversation is labelled with that counselor AND moved onto their number,
//     which is what puts it inside their team's inbox (see handover.ts)
//
// Auth: shared secret (env LSQ_WEBHOOK_SECRET) via `x-lsq-secret` header or
// `?secret=` query (LSQ webhook configs can't always set headers). Fails closed
// when unset. Always answers 200 for handled-but-skipped payloads so LSQ's
// automation report doesn't fill with retries for non-actionable events.

function authed(req: Request): boolean {
  const secret = process.env.LSQ_WEBHOOK_SECRET ?? "";
  if (!secret) return false;
  const given = req.headers.get("x-lsq-secret") ?? new URL(req.url).searchParams.get("secret") ?? "";
  return constEq(given, secret);
}

export async function POST(req: Request) {
  if (!process.env.LSQ_WEBHOOK_SECRET) return NextResponse.json({ error: "LSQ webhook not configured (LSQ_WEBHOOK_SECRET unset)" }, { status: 503 });
  if (!authed(req)) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  let body: unknown;
  try { body = await req.json(); } catch { return NextResponse.json({ error: "Invalid JSON" }, { status: 400 }); }
  const ev = parseLsqWebhook(body);

  // This endpoint is single-tenant BY CONSTRUCTION, and that is worth stating
  // rather than leaving to be inferred.
  //
  // Every other entry point resolves its tenant from the channel the event
  // arrived on. LeadSquared events carry no channel: they are authenticated by
  // one global shared secret (LSQ_WEBHOOK_SECRET) against one LeadSquared
  // account, configured in that account's own automations. So there is exactly
  // one business whose leads can reach here, and it is the company.
  //
  // That means the constant below is not a fallback or a guess — it is the only
  // correct answer while the credential is global. A second tenant cannot use
  // this route at all: they would have to be given the company's secret, which
  // would let them write company data. Onboarding one requires per-tenant LSQ
  // credentials and a per-tenant webhook path, which is tracked as separate
  // work; until then this scoping is exact.
  return withTenantIfEnabled(COMPANY_TENANT_ID, async (): Promise<NextResponse> => {

    const r = await applyLsqLead(ev);
    if (!r.handled) return NextResponse.json({ handled: false, reason: r.reason, event: ev.event });

    console.log(JSON.stringify({
      tag: "lsq_webhook", event: ev.event, phone: r.phone, stage: ev.stage ?? undefined,
      leadScore: ev.leadScore ?? undefined, assigned: r.assigned || undefined, moved: r.moved || undefined,
      drip: r.drip, scoreDrip: r.scoreDrip, marketingStopped: r.marketingStopped || undefined,
      welcomed: r.welcomed || undefined, note: r.note,
    }));
    return NextResponse.json({ ...r, event: ev.event });
  });
}

// LSQ's "Test" button sometimes probes with GET — confirm reachability without
// leaking anything or requiring the secret.
export async function GET() {
  return NextResponse.json({ ok: true, hint: "POST LeadSquared automation webhooks here with x-lsq-secret (or ?secret=)." });
}

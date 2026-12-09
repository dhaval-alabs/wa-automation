export const maxDuration = 30;
import { NextResponse } from "next/server";
import { constEq } from "@/lib/apiauth";
import { parseLsqWebhook } from "@/lib/lsqwebhook";
import { applyLsqLead } from "@/lib/lsqapply";
import { withTenantIfEnabled } from "@/lib/tenantcontext";
import { COMPANY_TENANT_ID } from "@/lib/tenant";
import { recordInbound, bodyShape, INBOUND_PROBES } from "@/lib/inboundprobe";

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
  // ── Every attempt is recorded, including the ones we refuse ───────────────
  //
  // "LeadSquared is not calling us", "LeadSquared is calling with the wrong
  // secret" and "LeadSquared is calling the wrong URL" all look identical from
  // the database: nothing. They have different fixes and different owners, and
  // without this the only way to tell them apart was to change something in
  // the LeadSquared console and wait a day. A recorded 401 is the most useful
  // line here — it proves the Automation exists and is pointed at the right
  // address, leaving only the credential.
  if (!process.env.LSQ_WEBHOOK_SECRET) {
    await recordInbound(INBOUND_PROBES.lsqWebhook, { status: 503, reason: "LSQ_WEBHOOK_SECRET is not set on this deployment", method: "POST" });
    return NextResponse.json({ error: "LSQ webhook not configured (LSQ_WEBHOOK_SECRET unset)" }, { status: 503 });
  }
  if (!authed(req)) {
    const offered = req.headers.get("x-lsq-secret") ? "x-lsq-secret header"
      : new URL(req.url).searchParams.get("secret") ? "?secret= query"
      : "none";
    await recordInbound(INBOUND_PROBES.lsqWebhook, {
      status: 401,
      // Where the credential came from, never what it was.
      reason: offered === "none" ? "no credential sent" : `credential sent via ${offered} did not match`,
      method: "POST",
    });
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  let body: unknown;
  try { body = await req.json(); } catch {
    await recordInbound(INBOUND_PROBES.lsqWebhook, { status: 400, reason: "body was not valid JSON", method: "POST" });
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }
  const ev = parseLsqWebhook(body);
  // Field NAMES and whether each resolved — never values. An unresolved
  // mail-merge token arrives as the literal "@{Lead:Phone,}" and counts as
  // empty, which is the whole point: that failure is invisible if you only
  // count requests.
  const shape = bodyShape(body);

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
    if (!r.handled) {
      await recordInbound(INBOUND_PROBES.lsqWebhook, { status: 200, reason: r.reason ?? "handled: false", shape, method: "POST" });
      return NextResponse.json({ handled: false, reason: r.reason, event: ev.event });
    }
    await recordInbound(INBOUND_PROBES.lsqWebhook, {
      status: 200,
      reason: `ok · stage=${ev.stage ?? "-"}${r.drip?.enrolled ? " · enrolled" : ""}`,
      shape, method: "POST",
    });

    console.log(JSON.stringify({
      tag: "lsq_webhook", event: ev.event, phone: r.phone ? `…${String(r.phone).slice(-4)}` : undefined, stage: ev.stage ?? undefined,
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
  // Recorded too. A GET arriving here usually means the webhook action was
  // configured with the wrong method, which otherwise reads as total silence.
  await recordInbound(INBOUND_PROBES.lsqWebhook, { status: 200, reason: "GET reachability probe (a webhook must POST)", method: "GET" });
  return NextResponse.json({ ok: true, hint: "POST LeadSquared automation webhooks here with x-lsq-secret (or ?secret=)." });
}

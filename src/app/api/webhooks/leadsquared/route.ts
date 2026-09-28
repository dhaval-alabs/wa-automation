export const maxDuration = 30;
import { NextResponse } from "next/server";
import { constEq } from "@/lib/apiauth";
import { parseLsqWebhook } from "@/lib/lsqwebhook";
import { upsertContacts, setContactAttributes, getContactByPhoneLoose, optoutSet, armFlow } from "@/lib/store";
import { syncOwnerByPhone } from "@/lib/handover";
import { getStageDrips, stageTransition } from "@/lib/stagedrips";
import { getScoreDrips, scoreTransition } from "@/lib/scoredrips";
import { stopMarketingEnrollments } from "@/lib/sequences";
import { getLeadWelcome, shouldWelcome, toWaNumber } from "@/lib/leadwelcome";
import { enroll, stopEnrollment } from "@/lib/sequences";
import { sendTemplateSingle } from "@/lib/whatsapp";
import { getDefaultChannel } from "@/lib/channels";
import { withTenantIfEnabled } from "@/lib/tenantcontext";
import { COMPANY_TENANT_ID } from "@/lib/tenant";

const last10 = (p: string) => (p || "").replace(/\D/g, "").slice(-10);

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

    if (!ev.phone) return NextResponse.json({ handled: false, reason: "no usable phone in payload", event: ev.event });

    // 1) Ensure the contact exists (no-op update if it already does — existing
    //    attributes win inside upsert, fresh LSQ values are applied in step 2).
    await upsertContacts(
      [{ phone: ev.phone, name: ev.name ?? undefined, email: ev.email ?? undefined }],
      "leadsquared",
    ).catch(() => undefined);

    // LSQ often stores 10-digit numbers while WhatsApp is always country-coded
    // (919…) — resolve the CANONICAL stored contact (suffix-aware) so the
    // attribute stamp and conversation lookup below hit, not miss. Its CURRENT
    // lsq_stage (pre-stamp) is the "previous stage" for the drip transition.
    const existing = await getContactByPhoneLoose(ev.phone).catch(() => null);
    const canonical = existing?.phone ?? ev.phone;
    const prevStage = existing?.attributes?.lsq_stage;
    const prevScore = existing?.attributes?.lsq_lead_score;
    const prevOwner = (existing?.attributes?.lsq_owner ?? "").trim();

    // 2) Stamp the LSQ picture (incoming wins — stage/owner changes must stick).
    const attrs: Record<string, string> = {};
    if (ev.leadId) attrs.lsq_lead_id = ev.leadId;
    if (ev.stage) attrs.lsq_stage = ev.stage;
    if (ev.ownerEmail || ev.ownerName) attrs.lsq_owner = ev.ownerName ?? ev.ownerEmail!;
    if (ev.source) attrs.lsq_source = ev.source;
    if (ev.leadScore) attrs.lsq_lead_score = ev.leadScore;
    if (Object.keys(attrs).length) await setContactAttributes(canonical, attrs).catch(() => undefined);

    // 2a-ii) A counsellor just took this lead. Stop the marketing nurture.
    //
    // The two funnels have different audiences: marketing speaks to strangers
    // at scale, sales speaks as the person who owns the lead. The moment
    // somebody owns them, a mass nurture landing alongside a personal
    // conversation is what makes the automation feel cheap — so it stops. Not
    // a handover; sales journeys are started by their own triggers.
    //
    // Only on a CHANGE from unowned to owned. A replayed webhook carrying the
    // same owner is a no-op, and a reassignment between two counsellors leaves
    // everything alone — the lead was never in the marketing lane for either.
    let marketingStopped = 0;
    const nowOwner = (ev.ownerName ?? ev.ownerEmail ?? "").trim();
    if (nowOwner && !prevOwner) {
      marketingStopped = await stopMarketingEnrollments(canonical).catch(() => 0);
    }

    // 2b) Stage drips (Phase 6): a stage TRANSITION starts the new stage's
    // nurture sequence and stops the other stage-managed ones. Idempotent
    // (replayed webhooks carry the same stage → no-op); opt-outs never enroll.
    let drip: { enrolled: string | null; stopped: number } | undefined;
    if (ev.stage && ev.stage !== prevStage) {
      const t = stageTransition(prevStage, ev.stage, await getStageDrips());
      if (t.enroll || t.stop.length) {
        for (const sid of t.stop) await stopEnrollment(sid, canonical).catch(() => undefined);
        let enrolled: string | null = null;
        if (t.enroll) {
          const optedOut = (await optoutSet().catch(() => new Set<string>())).has(last10(canonical));
          if (!optedOut) { await enroll(t.enroll, { phone: canonical }).catch(() => undefined); enrolled = t.enroll; }
        }
        drip = { enrolled, stopped: t.stop.length };
      }
    }

    // 2b-ii) Lead-SCORE drips. The same shape as the stage drips above, on the
    // other grading LeadSquared carries: mx_Lead_Score, which a counsellor sets
    // by hand (Hot / Warm / Cold / Junk). The two are configured separately
    // because the business uses them for different things, and a lead can move
    // on one without moving on the other.
    //
    // Run as its own transition rather than folded into the stage one: a
    // payload that carries both a new stage AND a new score is a lead that
    // genuinely changed twice, and silently dropping one of the two enrolments
    // would be a bug nobody could see from the outside.
    let scoreDrip: { enrolled: string | null; stopped: number } | undefined;
    if (ev.leadScore && ev.leadScore !== prevScore) {
      const t = scoreTransition(prevScore, ev.leadScore, await getScoreDrips());
      if (t.enroll || t.stop.length) {
        for (const sid of t.stop) await stopEnrollment(sid, canonical).catch(() => undefined);
        let enrolled: string | null = null;
        if (t.enroll) {
          const optedOut = (await optoutSet().catch(() => new Set<string>())).has(last10(canonical));
          if (!optedOut) { await enroll(t.enroll, { phone: canonical }).catch(() => undefined); enrolled = t.enroll; }
        }
        scoreDrip = { enrolled, stopped: t.stop.length };
      }
    }

    // 2c) Lead-welcome automation (landing-page form → WhatsApp flow). The
    // compliant cold-lead opener: send the approved template NOW and ARM the
    // question flow, so the lead's first reply runs the interactive Q&A inside the
    // 24h window (a sequence alone can't arm a flow). Idempotent — a `wa_welcome_at`
    // stamp stops a re-submitted form from re-blasting within 30 days; opt-outs
    // never fire. Dormant until enabled + a template and flow are chosen.
    let welcomed = false;
    try {
      const cfg = await getLeadWelcome();
      const stampedAt = existing?.attributes?.wa_welcome_at;
      const alreadyWelcomed = !!stampedAt && (Date.now() - Date.parse(stampedAt) < 30 * 86_400_000);
      const optedOut = (await optoutSet().catch(() => new Set<string>())).has(last10(canonical));
      if (shouldWelcome(cfg, ev, prevStage, { alreadyWelcomed, optedOut })) {
        const first = (ev.name ?? "").trim().split(/\s+/)[0] || "there";
        const channel = (await getDefaultChannel().catch(() => null)) ?? undefined;
        const waPhone = toWaNumber(canonical);   // LSQ 10-digit → 91… so WhatsApp can deliver
        const sent = await sendTemplateSingle(waPhone, cfg.templateName, cfg.languageCode, cfg.nameParam ? [first] : [], channel);
        if (sent.error) console.error("[lsq_webhook] lead-welcome template failed:", sent.error);
        else {
          await armFlow([waPhone], cfg.flowId, null).catch(() => undefined);
          await setContactAttributes(canonical, { wa_welcome_at: new Date().toISOString() }).catch(() => undefined);
          welcomed = true;
        }
      }
    } catch (e) { console.error("[lsq_webhook] lead-welcome", e); }

    // 3) Owner → the portal's own idea of ownership.
    //
    //    LSQ owns a lead by PERSON; the portal owns it by NUMBER, and the number
    //    is what team scoping reads. So this both labels the chat (assigned_to,
    //    a display name) and, where the owner maps to a line, MOVES it — which is
    //    what actually lets the receiving team open it. Writing only the name was
    //    the old bug: a chat could read "Divesh" while sitting on a sales number
    //    Divesh's team could not see.
    //
    //    `lsq_owner_email` remembers who we last acted on, so a later sweep can
    //    tell a genuine re-owning apart from a replayed webhook.
    let assigned: string | false = false;
    let moved = false;
    let assignNote: string | undefined;
    if (ev.ownerEmail) {
      const r = await syncOwnerByPhone(canonical, ev.ownerEmail, "leadsquared").catch(() => null);
      if (r) {
        assigned = r.assigned ?? false;
        moved = r.moved;
        assignNote = r.note;
        await setContactAttributes(canonical, { lsq_owner_email: ev.ownerEmail }).catch(() => undefined);
      }
    }

    console.log(JSON.stringify({ tag: "lsq_webhook", event: ev.event, phone: `…${ev.phone.slice(-4)}`, stage: ev.stage ?? undefined, leadScore: ev.leadScore ?? undefined, assigned: assigned || undefined, moved: moved || undefined, drip, scoreDrip, marketingStopped: marketingStopped || undefined, welcomed: welcomed || undefined, note: assignNote }));
    return NextResponse.json({ handled: true, event: ev.event, phone: `…${ev.phone.slice(-4)}`, attributes: Object.keys(attrs), assigned, ...(moved ? { moved } : {}), ...(drip ? { drip } : {}), ...(scoreDrip ? { scoreDrip } : {}), ...(marketingStopped ? { marketingStopped } : {}), ...(welcomed ? { welcomed } : {}), ...(assignNote ? { note: assignNote } : {}) });
  });
}

// LSQ's "Test" button sometimes probes with GET — confirm reachability without
// leaking anything or requiring the secret.
export async function GET() {
  return NextResponse.json({ ok: true, hint: "POST LeadSquared automation webhooks here with x-lsq-secret (or ?secret=)." });
}

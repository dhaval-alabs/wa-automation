export const maxDuration = 30;
import { NextResponse } from "next/server";
import { constEq } from "@/lib/apiauth";
import { parseLsqWebhook } from "@/lib/lsqwebhook";
import { upsertContacts, setContactAttributes, getContactByPhoneLoose, getConversationByPhone, assignConversation } from "@/lib/store";
import { listUsers } from "@/lib/team";

export const dynamic = "force-dynamic";

// LeadSquared → portal webhook (Phase 4 of the counselor workflow). Configure
// LSQ Automations (Lead Created / Owner Changed / Stage Changed) with a Webhook
// action posting here — see docs/lsq-webhooks.md for the exact payload to paste.
//
// What one event does, driven by whichever fields are present:
//   • upserts the contact (so the lead exists in the portal BEFORE any message)
//   • stores lsq_lead_id / lsq_stage / lsq_owner as contact attributes
//   • owner email matching a portal team member → the lead's WhatsApp
//     conversation is auto-assigned to that counselor (visible in Live Chat)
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

  if (!ev.phone) return NextResponse.json({ handled: false, reason: "no usable phone in payload", event: ev.event });

  // 1) Ensure the contact exists (no-op update if it already does — existing
  //    attributes win inside upsert, fresh LSQ values are applied in step 2).
  await upsertContacts(
    [{ phone: ev.phone, name: ev.name ?? undefined, email: ev.email ?? undefined }],
    "leadsquared",
  ).catch(() => undefined);

  // LSQ often stores 10-digit numbers while WhatsApp is always country-coded
  // (919…) — resolve the CANONICAL stored phone (suffix-aware) so the attribute
  // stamp and conversation lookup below hit the real contact, not a miss.
  const canonical = (await getContactByPhoneLoose(ev.phone).catch(() => null))?.phone ?? ev.phone;

  // 2) Stamp the LSQ picture (incoming wins — stage/owner changes must stick).
  const attrs: Record<string, string> = {};
  if (ev.leadId) attrs.lsq_lead_id = ev.leadId;
  if (ev.stage) attrs.lsq_stage = ev.stage;
  if (ev.ownerEmail || ev.ownerName) attrs.lsq_owner = ev.ownerName ?? ev.ownerEmail!;
  if (ev.source) attrs.lsq_source = ev.source;
  if (Object.keys(attrs).length) await setContactAttributes(canonical, attrs).catch(() => undefined);

  // 3) Owner → counselor assignment. assigned_to stores the team member's NAME
  //    (that's what the inbox filters/labels use), matched by email.
  let assigned: string | false = false;
  let assignNote: string | undefined;
  if (ev.ownerEmail) {
    const user = (await listUsers().catch(() => []))
      .find(u => u.active && u.email.toLowerCase() === ev.ownerEmail);
    if (!user) assignNote = "owner email has no portal team member";
    else if (!user.name.trim()) assignNote = "team member has no display name — set one in Settings → Team";   // "" would UNassign
    else {
      const conv = await getConversationByPhone(canonical).catch(() => null);
      if (!conv) assignNote = "no conversation yet — attribute stored, will show once the lead messages";
      else {
        await assignConversation(conv.id, user.name).catch(() => undefined);
        assigned = user.name;
      }
    }
  }

  console.log(JSON.stringify({ tag: "lsq_webhook", event: ev.event, phone: `…${ev.phone.slice(-4)}`, stage: ev.stage ?? undefined, assigned: assigned || undefined, note: assignNote }));
  return NextResponse.json({ handled: true, event: ev.event, phone: `…${ev.phone.slice(-4)}`, attributes: Object.keys(attrs), assigned, ...(assignNote ? { note: assignNote } : {}) });
}

// LSQ's "Test" button sometimes probes with GET — confirm reachability without
// leaking anything or requiring the secret.
export async function GET() {
  return NextResponse.json({ ok: true, hint: "POST LeadSquared automation webhooks here with x-lsq-secret (or ?secret=)." });
}

import { countGate, tenantRowCount } from "@/lib/featuregate";
import { NextResponse } from "next/server";
import { requireRoleAdmin, currentUser } from "@/lib/auth";
import { exchangeSignupCode, subscribeWaba, registerPhone } from "@/lib/embeddedsignup";
import { saveChannel, claimForConnect, type Channel } from "@/lib/channels";
import { logActivity } from "@/lib/team";
import { scoped } from "@/lib/routescope";
import { errorBody } from "@/lib/plainerror";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

// POST — finish Meta Embedded Signup (the "Connect with Facebook" buttons in
// Settings → WhatsApp numbers). Body: { code, wabaId, phoneNumberId, name,
// coex?, mode? }. Exchanges the code for a business token, subscribes our app
// to the WABA's webhooks, and saves the number as a channel.
//
// coex=true is the coexistence flavour (the admin scanned a QR from the
// number's WhatsApp Business phone app): the number is registered by that flow
// itself, so the Cloud API /register call is SKIPPED — it would fail on a
// coexistence number. Coexistence lines are counselors' 1:1 numbers, so they
// default to mode "manual" (no AI/flows/sequences); pass mode:"full" to opt
// into automation. New numbers get a best-effort /register and mode "full".
//
// Connected numbers are never made the default-for-sends here — the primary
// number (env or the explicitly flagged channel) keeps owning broadcasts until
// an admin flips the default in the channel editor.
export const POST = scoped(async (req: Request) => {
  if (!(await requireRoleAdmin())) return NextResponse.json({ error: "Admins only" }, { status: 403 });

  let body: { code?: string; wabaId?: string; phoneNumberId?: string; name?: string; coex?: boolean; mode?: string };
  try { body = await req.json(); } catch { return NextResponse.json({ error: "Invalid JSON" }, { status: 400 }); }

  const { code, wabaId, phoneNumberId } = body;
  const coex = body.coex === true;
  if (!code) return NextResponse.json({ error: "Missing signup code" }, { status: 400 });
  if (!wabaId || !phoneNumberId) return NextResponse.json({ error: "Missing wabaId / phoneNumberId from signup" }, { status: 400 });

  // 0. Is this number already a channel? STRICT lookup (throws on query
  // failure), and BEFORE the code exchange — the signup code is single-use, so
  // a database hiccup must abort while the popup result is still repeatable.
  // A reconnect must update the row IN PLACE: a duplicate phone_number_id
  // breaks inbound routing (getChannelByPhoneNumberId's .maybeSingle() errors
  // on multiple rows and the webhook falls back to env-mode handling).
  //
  // Across every business, and reused only when it is THIS workspace's row: a
  // number another workspace already has is refused rather than re-pointed at
  // this login (channels.ts claimForConnect; fails closed with a 503).
  const claim = await claimForConnect("whatsapp", [phoneNumberId]);
  if (!claim.ok) return NextResponse.json({ ...errorBody(claim.error) }, { status: claim.status });
  const existing: Channel | undefined = claim.prior ?? undefined;

  // Plan limit on WhatsApp numbers (entitlements.ts). A reconnect of a number
  // already here is not a new number. Checked before the single-use code is spent.
  if (!existing) {
    const full = await countGate("numbers", await tenantRowCount("wa_channels", { kind: "whatsapp", active: true }));
    if (full) return full;
  }

  // 1. code → business access token
  const ex = await exchangeSignupCode(code);
  if (!ex.ok || !ex.token) return NextResponse.json({ ...errorBody(ex.error || "Token exchange failed") }, { status: 502 });

  // 2. subscribe our app to this WABA (inbound → our webhook)
  const sub = await subscribeWaba(wabaId, ex.token);
  if (!sub.ok) return NextResponse.json({ error: `Connected but webhook subscribe failed: ${sub.error}` }, { status: 502 });

  // 2b. Cloud API registration — NEW non-coex numbers only (see header note; a
  // reconnect was registered on first connect). Best-effort: some Embedded
  // Signup flows pre-register, and that answer is safe to surface as a notice.
  let notice: string | undefined;
  if (!coex && !existing) {
    const reg = await registerPhone(phoneNumberId, ex.token);
    if (!reg.ok) notice = `Number saved, but Cloud API registration reported: ${reg.error}. If sends fail, register it once in WhatsApp Manager.`;
  }

  // 3. persist as a channel. Reconnects refresh the token IN PLACE and must
  // not disturb what the admin configured — keep the row's name, default flag,
  // AI persona, and (unless the body overrides it) mode.
  try {
    // What to write for mode: an explicit body override always wins; otherwise
    // a NEW coexistence line starts "manual" (counselor 1:1 — no automation)
    // and everything else leaves the column untouched — which both preserves
    // an existing row's setting on reconnect and keeps the key absent for
    // databases missing migration 0060 (saveChannel's PGRST204 guard).
    const modePatch = (body.mode === "manual" || body.mode === "full" || body.mode === "broadcast")
      ? { mode: body.mode as "manual" | "full" | "broadcast" }
      : (!existing && coex) ? { mode: "manual" as const } : {};
    const saved = await saveChannel({
      ...(existing ? { id: existing.id } : {}),
      name: body.name?.trim() || existing?.name || `WhatsApp ${phoneNumberId}`,
      phoneId: phoneNumberId,
      wabaId,
      token: ex.token,
      appId: process.env.META_WA_APP_ID ?? null,
      agentId: existing?.agentId ?? null,
      isDefault: existing?.isDefault ?? false,
      ...modePatch,
      // coex is only sent when true, so a database missing migration 0063
      // keeps saving non-coex numbers (PGRST204 guard skips absent keys).
      ...(coex ? { coex: true } : {}),
    });
    logActivity(await currentUser(), "channel.connect", `${saved.name} (${saved.phoneId})${coex ? " coexistence" : ""}${existing ? " reconnect" : ""}`);
    return NextResponse.json({
      success: true,
      channel: { id: saved.id, name: saved.name, phoneId: saved.phoneId, wabaId: saved.wabaId, coex: saved.coex, mode: saved.mode },
      ...(notice ? { notice } : {}),
    });
  } catch (e) {
    const msg = e instanceof Error ? e.message : "Failed to save channel";
    return NextResponse.json({ ...errorBody(coex ? `${msg} — if this mentions a missing "coex" column, apply migration 0063_coex.sql` : msg) }, { status: 500 });
  }
});

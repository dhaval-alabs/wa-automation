import { countGate, tenantRowCount } from "@/lib/featuregate";
import { NextResponse } from "next/server";
import { requireRoleAdmin, currentUser } from "@/lib/auth";
import { exchangeSignupCode, subscribeWaba, registerPhone } from "@/lib/embeddedsignup";
import { saveChannel, claimForConnect, getChannel, displayNumberFor, verifyWhatsappPhoneId, wabaStillUsed, type Channel } from "@/lib/channels";
import { disconnectWaba, keptForSafety, type WabaRelease } from "@/lib/wabarelease";
import { forgetNumberStatus } from "@/lib/numberstatus";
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

  let body: { code?: string; wabaId?: string; phoneNumberId?: string; name?: string; coex?: boolean; mode?: string; reconnectId?: string };
  try { body = await req.json(); } catch { return NextResponse.json({ error: "Invalid JSON" }, { status: 400 }); }

  const { code, wabaId, phoneNumberId } = body;
  const coex = body.coex === true;
  if (!code) return NextResponse.json({ error: "Missing signup code" }, { status: 400 });
  if (!wabaId || !phoneNumberId) return NextResponse.json({ error: "Missing wabaId / phoneNumberId from signup" }, { status: 400 });

  // "Reconnect" from a number's own drawer: back onto THAT entry, never a new one.
  if (typeof body.reconnectId === "string" && body.reconnectId.trim()) {
    return reconnectNumber(body.reconnectId.trim(), { code, wabaId: wabaId.trim(), phoneNumberId: phoneNumberId.trim(), coex });
  }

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

// ── Reconnect (15 Dec 2026) ─────────────────────────────────────────────────
// A number that dropped off Meta, or whose connecting never finished, used to
// come back only through "Connect existing app number", which made a SECOND
// entry and split the person's chats between two rows. Reconnect runs the same
// Meta window from the number's own drawer and writes the result onto that
// entry, so chats, owner history, team, mode, AI persona and CRM source stay.
//
// Which WhatsApp account Meta uses is Meta's choice: Embedded Signup ignores an
// account id passed in advance. A phone-app number keeps its existing account,
// so normally nothing new appears. When Meta does hand back a different one,
// Mindbird lets go of the OLD account (never while another number uses it, and
// not when it can't tell) and names it, so an admin can delete it in Meta.
//
// Checks, in order, before the single-use code is spent:
//   • only this business's own WhatsApp number (getChannel is scoped);
//   • the phone Meta returned is not already another entry, here or in any
//     other business (claimForConnect, fails closed);
// and after the exchange, before anything is subscribed or saved:
//   • while Meta can still read this entry's old phone, the returned phone must
//     be the same one. A number Meta has dropped can't be read, so then the
//     answer says which phone is now on the entry.
const digits = (n: string) => n.replace(/\D/g, "");
const last4 = (n: string) => digits(n).slice(-4);
async function within<T>(p: Promise<T>, ms: number, fallback: T): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const slow = new Promise<T>(r => { timer = setTimeout(() => r(fallback), ms); });
  try { return await Promise.race([p.catch(() => fallback), slow]); }
  finally { clearTimeout(timer); }
}

async function reconnectNumber(id: string, p: { code: string; wabaId: string; phoneNumberId: string; coex: boolean }) {
  const target = await getChannel(id);
  if (!target || (target.kind ?? "whatsapp") !== "whatsapp") {
    return NextResponse.json({ error: "That number isn't in your Numbers list any more. Reload the page and try again." }, { status: 404 });
  }
  const claim = await claimForConnect("whatsapp", [p.phoneNumberId]);
  if (!claim.ok) return NextResponse.json({ ...errorBody(claim.error) }, { status: claim.status });
  if (claim.prior && claim.prior.id !== target.id) {
    return NextResponse.json({ error: `That phone is already in Mindbird as "${claim.prior.name}". Open that number instead, or delete it first. Nothing was changed.` }, { status: 409 });
  }
  const before = await within(displayNumberFor(target), 3000, null);

  const ex = await exchangeSignupCode(p.code);
  if (!ex.ok || !ex.token) return NextResponse.json({ ...errorBody(ex.error || "Token exchange failed") }, { status: 502 });

  const checked = await within(verifyWhatsappPhoneId(p.phoneNumberId, ex.token), 5000, null);
  const after = checked?.ok ? (checked.displayPhone ?? null) : null;
  if (before && after && digits(before) !== digits(after)) {
    return NextResponse.json({ error: `Meta connected the phone ending …${last4(after)}, but this number is the phone ending …${last4(before)}. Nothing was changed. To add that phone as its own number, use ${p.coex || target.coex ? "Connect existing app number" : "Connect with Facebook"}.` }, { status: 409 });
  }

  const sub = await subscribeWaba(p.wabaId, ex.token);
  if (!sub.ok) return NextResponse.json({ error: `Connected but webhook subscribe failed: ${sub.error}` }, { status: 502 });

  const coex = p.coex || target.coex;
  let notice: string | undefined;
  if (!coex) {
    const reg = await registerPhone(p.phoneNumberId, ex.token);
    if (!reg.ok) notice = `Number reconnected, but Cloud API registration reported: ${reg.error}. If sends fail, register it once in WhatsApp Manager.`;
  }

  let saved: Channel;
  try {
    saved = await saveChannel({
      id: target.id,
      name: target.name,
      phoneId: p.phoneNumberId,
      wabaId: p.wabaId,
      token: ex.token,
      appId: target.appId || process.env.META_WA_APP_ID || null,
      agentId: target.agentId ?? null,
      isDefault: target.isDefault,
      active: target.active,
      ...(coex ? { coex: true } : {}),
    });
  } catch (e) {
    return NextResponse.json({ ...errorBody(e instanceof Error ? e.message : "Failed to save the number") }, { status: 500 });
  }

  // The Numbers list remembers each status for 5 minutes; this one just changed.
  forgetNumberStatus(target.phoneId);
  forgetNumberStatus(p.phoneNumberId);

  const oldWaba = (target.wabaId ?? "").trim();
  const sameAccount = !oldWaba || oldWaba === p.wabaId;
  let oldAccount: WabaRelease | undefined;
  if (!sameAccount) {
    let shared: boolean | null;
    try { shared = await wabaStillUsed(oldWaba, target.id); } catch { shared = null; }
    oldAccount = shared === null ? keptForSafety(oldWaba) : await disconnectWaba(oldWaba, target.token, { shared });
  }

  const phone = after ? ` It is the phone ${after}.` : "";
  const note = sameAccount
    ? `Reconnected. "${saved.name}" is connected again on the same WhatsApp account (ID ${p.wabaId}), with its chats and settings.${phone}`
    : `Reconnected. "${saved.name}" keeps its chats and settings, but Meta connected it through a different WhatsApp account (ID ${p.wabaId}).${phone} About the old one: ${oldAccount!.note}`;
  logActivity(await currentUser(), "channel.reconnect", `${saved.name} (${saved.phoneId})${after ? ` …${last4(after)}` : ""} ${sameAccount ? "same WhatsApp account" : `moved from WhatsApp account ${oldWaba} to ${p.wabaId}; old ${oldAccount!.disconnected ? "disconnected" : `kept (${oldAccount!.reason})`}`}`);
  return NextResponse.json({
    success: true,
    channel: { id: saved.id, name: saved.name, phoneId: saved.phoneId, wabaId: saved.wabaId, coex: saved.coex, mode: saved.mode },
    reconnect: { sameAccount, phone: after, note, ...(oldAccount ? { oldAccount } : {}) },
    ...(notice ? { notice } : {}),
  });
}

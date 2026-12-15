import { countGate, tenantRowCount } from "@/lib/featuregate";
import { NextResponse } from "next/server";
import { listChannels, getChannel, saveChannel, deleteChannel, verifyWhatsappPhoneId, displayNumberFor, claimForConnect, wabaStillUsed, type Channel } from "@/lib/channels";
import { disconnectWaba } from "@/lib/wabarelease";
import { subscribeWaba } from "@/lib/embeddedsignup";
import { currentUser, requireRoleAdmin } from "@/lib/auth";
import { logActivity } from "@/lib/team";
import { scoped } from "@/lib/routescope";
import { platformCredsAllowed } from "@/lib/platformcreds";
import { errorBody, plainError } from "@/lib/plainerror";

export const dynamic = "force-dynamic";

const mask = (t: string) => (t.length > 8 ? `${t.slice(0, 4)}…${t.slice(-4)}` : "••••");

// A WhatsApp number's real, dialable number, as Meta shows it ("+91 93113 19007").
// Only the phone-number ID is stored, and a list of IDs told nobody which line
// was which (27 Nov 2026). Looked up with the number's OWN token, cached per
// process (displayNumberFor), and never allowed to hold the list up: a slow or
// failed lookup just leaves the number blank.
const LOOKUP_MS = 3000;
async function dialable(c: Channel): Promise<string | null> {
  if ((c.kind ?? "whatsapp") !== "whatsapp") return null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const slow = new Promise<null>(r => { timer = setTimeout(() => r(null), LOOKUP_MS); });
  try { return await Promise.race([displayNumberFor(c).catch(() => null), slow]); }
  finally { clearTimeout(timer); }
}

// GET — all channels with masked tokens (never echo full tokens to the browser).
export const GET = scoped(async () => {
  try {
    const rows = await listChannels();
    const numbers = await Promise.all(rows.map(dialable));
    const channels = rows.map((c, i) => ({ ...c, token: mask(c.token), displayPhone: numbers[i] }));
    // The env number (META_WA_*) is the COMPANY's own line. Every other
    // workspace was shown it as its "Connected number · env-managed", with the
    // company's phone-number id, WABA id and app id, although it can neither
    // send from it (lib/platformcreds.ts) nor claim it (saving needs a token
    // Meta accepts for that number). Same rule as the credentials themselves.
    if (!platformCredsAllowed()) {
      return NextResponse.json({ channels, envMode: false, envPrimary: null, envManaged: false });
    }
    const envMode = !!process.env.META_WA_ACCESS_TOKEN && channels.length === 0;
    // The primary number's non-secret identifiers (never the token), so the
    // portal can prefill a channel form to bring the env number under management.
    const envPrimary = {
      phoneId: process.env.META_WA_PHONE_NUMBER_ID ?? "",
      wabaId: process.env.META_WA_WABA_ID ?? "",
      appId: process.env.META_WA_APP_ID ?? "",
      hasToken: !!process.env.META_WA_ACCESS_TOKEN,
    };
    // Whether the env primary is already managed as a channel row here.
    const envManaged = !!envPrimary.phoneId && channels.some(c => c.phoneId === envPrimary.phoneId);
    return NextResponse.json({ channels, envMode, envPrimary, envManaged });
  } catch (err) {
    return NextResponse.json({ channels: [], notice: plainError(err) });
  }
});

// POST — create/update a channel. Leave token empty on edit to keep the old one.
export const POST = scoped(async (req: Request) => {
  if (!(await requireRoleAdmin())) return NextResponse.json({ error: "Admins only" }, { status: 403 });
  let body: Partial<Channel> & { name?: string; phoneId?: string; wabaId?: string; token?: string };
  try { body = await req.json(); } catch { return NextResponse.json({ error: "Invalid JSON" }, { status: 400 }); }
  if (!body.name?.trim() || !body.phoneId?.trim() || !body.wabaId?.trim()) {
    return NextResponse.json({ error: "name, phoneId and wabaId are required" }, { status: 400 });
  }
  // Plan limit on WhatsApp numbers (entitlements.ts): only a NEW number counts.
  if (!body.id) {
    const full = await countGate("numbers", await tenantRowCount("wa_channels", { kind: "whatsapp", active: true }));
    if (full) return full;
  }
  try {
    // Editing by id: only this workspace's own number (getChannel is scoped to
    // the asking business), whatever the token field says.
    const existing = body.id ? await getChannel(body.id) : null;
    if (body.id && !existing) return NextResponse.json({ error: "Channel not found" }, { status: 404 });
    // A number already connected to another workspace is refused, never
    // re-pointed (channels.ts claimForConnect).
    const claim = await claimForConnect("whatsapp", [body.phoneId]);
    if (!claim.ok) return NextResponse.json({ ...errorBody(claim.error) }, { status: claim.status });
    let token = (body.token ?? "").trim();
    if ((!token || token.includes("…")) && existing) token = existing.token;
    if (!token) return NextResponse.json({ error: "Access token is required" }, { status: 400 });
    // phoneId is hand-typed here (Embedded Signup, the other way to add a
    // number, gets it straight from Meta's own callback) — verify it resolves
    // with this token before persisting, so a typo/permission gap fails with a
    // clear message now instead of surfacing later as silently-dropped inbound
    // webhooks or a cryptic Graph error on the first send.
    const verify = await verifyWhatsappPhoneId(body.phoneId!, token);
    if (!verify.ok) {
      return NextResponse.json({ error: `Couldn't verify this phone number with Meta: ${verify.error}. Check the phone number id and that this token has access to it.` }, { status: 400 });
    }
    // Unlike Embedded Signup (embeddedsignup.ts), a hand-typed number here has
    // never had our app subscribed to its WABA's webhooks — without this call
    // Meta has nothing to deliver to, no matter how "Connected" the number
    // looks in Business Manager. Best-effort: some tokens are scoped to
    // messaging only and can't manage subscriptions, so a failure here
    // shouldn't block saving a number meant only for outbound sends.
    const sub = await subscribeWaba(body.wabaId!, token);
    const saved = await saveChannel({ ...body, name: body.name!, phoneId: body.phoneId!, wabaId: body.wabaId!, token });
    logActivity(await currentUser(), "channel.save", `${saved.name} (${saved.phoneId}${verify.displayPhone ? ` · ${verify.displayPhone}` : ""})`);
    return NextResponse.json({
      success: true,
      channel: { ...saved, token: mask(saved.token) },
      ...(!sub.ok ? { notice: `Number saved, but the webhook subscription failed: ${sub.error}. Inbound messages/replies won't reach Live Chat until this is fixed — re-save with a token that has whatsapp_business_management, or run the subscribe manually.` } : {}),
    });
  } catch (err) {
    return NextResponse.json(errorBody(err), { status: 500 });
  }
});

// DELETE — remove a number, and let go of its WhatsApp account at Meta
// (15 Dec 2026). Removing only the row left Meta sending that account's
// messages to Mindbird and the account sitting in the business portfolio.
//
// Order matters: "does another number still use this account?" is answered
// BEFORE anything is deleted, and if it can't be answered nothing is deleted,
// so the delete can simply be tried again. Unsubscribing an account another
// number uses would cut that number off. Meta itself has no way for an app to
// delete a WhatsApp account, so the answer names the account (name + ID) for an
// admin to delete in Meta Business Suite.
export const DELETE = scoped(async (req: Request) => {
  if (!(await requireRoleAdmin())) return NextResponse.json({ error: "Admins only" }, { status: 403 });
  let body: { id?: string };
  try { body = await req.json(); } catch { return NextResponse.json({ error: "Invalid JSON" }, { status: 400 }); }
  if (!body.id) return NextResponse.json({ error: "id required" }, { status: 400 });
  // Only this workspace's own number; another business's id is "not found".
  const channel = await getChannel(body.id);
  if (!channel) return NextResponse.json({ error: "Channel not found" }, { status: 404 });
  const waba = (channel.kind ?? "whatsapp") === "whatsapp" ? (channel.wabaId ?? "").trim() : "";
  let shared = false;
  if (waba) {
    try { shared = await wabaStillUsed(waba, channel.id); }
    catch {
      return NextResponse.json({ error: "Mindbird couldn't check whether another number uses this number's WhatsApp account, so nothing was removed. Try again in a minute." }, { status: 503 });
    }
  }
  try {
    await deleteChannel(body.id);
    logActivity(await currentUser(), "channel.delete", body.id);
  } catch (err) {
    return NextResponse.json(errorBody(err), { status: 500 });
  }
  if (!waba) return NextResponse.json({ success: true });
  const whatsappAccount = await disconnectWaba(waba, channel.token, { shared });
  logActivity(await currentUser(), "channel.waba_release", `${waba} ${whatsappAccount.disconnected ? "disconnected" : `kept (${whatsappAccount.reason})`}`);
  return NextResponse.json({ success: true, whatsappAccount });
});

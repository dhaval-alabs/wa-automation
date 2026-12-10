import { NextResponse } from "next/server";
import { requireRoleAdmin, currentUser } from "@/lib/auth";
import { exchangeForLongLivedToken, resolveFacebookPages, grantedScopes, noGrantMessage, FB_COMMENT_SCOPE, fbScopesKey } from "@/lib/embeddedsignup";
import { saveMessengerChannel, subscribePageToApp, claimForConnect } from "@/lib/channels";
import { setSetting } from "@/lib/store";
import { logActivity } from "@/lib/team";
import { scoped } from "@/lib/routescope";
import { errorBody } from "@/lib/plainerror";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

// Tagged so one attempt is enough to tell which step failed, from logs alone.
const TAG = "[fb-onboarding]";
const mask = (t: string) => (t.length > 8 ? `${t.slice(0, 4)}…${t.slice(-4)}` : "••••");

// POST { token, pageId?, name? } — finish "Connect with Facebook" for a
// Messenger (Page) channel.
//
// `token` is the short-lived USER token the FB.login popup returns (see
// launchFacebookSignup for why this is a token and not an authorization code).
// We upgrade it to a long-lived one, list the Pages this login can act on, and —
// once the admin picks a Page — save a channel with that Page's OWN token and
// subscribe the Page to our webhook.
//
// Without a pageId the response is always { needsPageChoice, pages }, even for
// a single Page, and the client posts again with the SAME token plus a pageId. The user token is already
// in the browser (that is how it arrived), so re-sending it costs nothing —
// whereas parking it server-side would put a live credential in the database for
// the length of a click. PAGE tokens never reach the client either way.
export const POST = scoped(async (req: Request) => {
  if (!(await requireRoleAdmin())) return NextResponse.json({ error: "Admins only" }, { status: 403 });

  let body: { token?: string; pageId?: string; name?: string };
  try { body = await req.json(); } catch { return NextResponse.json({ error: "Invalid JSON" }, { status: 400 }); }

  const userToken = body.token?.trim();
  if (!userToken) return NextResponse.json({ error: "Missing Facebook login" }, { status: 400 });

  // A PAGE token inherits the lifetime of the user token it was derived from, so
  // this must happen BEFORE resolveFacebookPages — afterwards the Page tokens are
  // already minted from the short one and would expire within the hour. Failure
  // is not fatal: a token that is already long-lived comes back unchanged.
  const long = await exchangeForLongLivedToken(userToken).catch(() => ({ ok: false } as const));
  const token = ("token" in long && long.ok && long.token) ? long.token : userToken;
  if (!("token" in long && long.ok)) console.warn(TAG, "long-lived upgrade skipped");

  // What Meta ACTUALLY granted — logged every time, because "works for my own
  // account, not for anyone else's" is decided here and nowhere else.
  const scopes = await grantedScopes(token);
  console.log(TAG, "granted scopes", { scopes: scopes ?? "(probe failed)" });

  const res = await resolveFacebookPages(token);
  if (!res.ok || !res.pages?.length) {
    // THREE causes produce one empty Page list and they need opposite fixes, so
    // name which one it is rather than asserting there is no Page:
    //   • no pages_* permission at all → this Meta app's review/configuration
    //   • pages_show_list missing      → same, narrower
    //   • permissions fine, no Page attached → the Page wasn't ticked on Meta's
    //     "Choose the Pages…" step, and Facebook won't re-ask while the grant stands
    const noGrant = noGrantMessage(scopes, "pages_", "Facebook Page");
    const canList = scopes?.includes("pages_show_list");
    console.error(TAG, "page resolve failed", { error: res.error, noGrant: !!noGrant, canList, scopes: scopes ?? "(probe failed)" });
    const error = noGrant
      ?? (scopes && !canList
        ? "Facebook granted the connection but not permission to list your Pages, so we can't see which Page to set up. Remove this app under Facebook → Settings → Business integrations, then connect again and leave every permission enabled."
        : scopes
          ? "Facebook granted the permissions but attached no Page to them. On Meta's \"Choose the Pages you want to use\" step, tick the Page and continue — Facebook won't ask again while the current approval stands, so first remove this app under Facebook → Settings → Business integrations."
          : res.error ?? "No Facebook Page found");
    return NextResponse.json({ ...errorBody(error), diagnostic: { scopes: scopes ?? undefined } }, { status: 502 });
  }

  // A login alone NEVER connects a Page — even when it reaches only one. While
  // an earlier approval stands, Facebook hands the SDK a login even when the
  // admin just closes the popup, so "a token arrived" does not mean "they chose
  // to connect". Only an explicit pageId saves anything.
  const pageId = body.pageId?.trim();
  const chosen = pageId ? res.pages.find(p => p.id === pageId) : null;
  if (!chosen) {
    return NextResponse.json({ needsPageChoice: true, pages: res.pages.map(p => ({ id: p.id, name: p.name })) });
  }

  // Reconnecting must update the row IN PLACE. A duplicate page_id breaks
  // inbound routing, because getChannelByPageId's .maybeSingle() errors on
  // duplicates and every Messenger DM then fails to match.
  //
  // But only THIS workspace's row. The lookup used to be getChannelByPageId —
  // the inbound router, which matches across every business — so connecting a
  // Page another workspace already had overwrote that workspace's channel with
  // this login's token. Another workspace's Page is now a refusal (0133 makes
  // a second messenger row for one Page impossible as well).
  const claim = await claimForConnect("messenger", [chosen.id]);
  if (!claim.ok) {
    console.warn(TAG, "page refused", { pageId: chosen.id, status: claim.status });
    return NextResponse.json({ ...errorBody(claim.error) }, { status: claim.status });
  }
  const prior = claim.prior;
  if (prior) console.log(TAG, "updating existing channel in place", { channelId: prior.id, pageId: chosen.id });

  try {

    const saved = await saveMessengerChannel({
      id: prior?.id,
      name: body.name?.trim() || chosen.name,
      pageId: chosen.id,
      token: chosen.token,
      // Preserve what an admin already configured rather than silently resetting
      // the persona, KB topic or on/off state on a reconnect.
      agentId: prior?.agentId ?? null,
      ...(prior ? { kbTag: prior.kbTag, active: prior.active, isDefault: prior.isDefault } : {}),
    });
    // Without this Meta delivers no message or feed events at all — the exact
    // reason a hand-added Page "didn't work".
    const webhook = await subscribePageToApp(saved.pageId ?? chosen.id, chosen.token);

    // Remember what Meta granted, so a missing comment permission is said out
    // loud instead of discovered when a comment rule never fires. Same trap as
    // Instagram: a Page can carry the `feed` subscription without the permission
    // that makes Meta deliver it, so only the grant list settles it.
    if (scopes?.length) {
      await setSetting(fbScopesKey(saved.id), scopes).catch(e => console.error(TAG, "could not store granted scopes", e));
    }
    // null scopes mean the probe failed — unknown, never "not granted".
    const commentsGranted = scopes?.length ? scopes.includes(FB_COMMENT_SCOPE) : null;
    const reported = (webhook.ok && !webhook.degraded && commentsGranted === false)
      ? { ...webhook, degraded: true, detail: `${saved.name} is connected and Messenger DMs will arrive — but comment access wasn't granted, so comment-to-DM rules can never fire on this Page.` }
      : webhook;

    logActivity(await currentUser(), "channel.connect",
      `${saved.name} (Messenger ${saved.pageId}) via Facebook login${prior ? " reconnect" : ""} — webhook ${webhook.ok ? (webhook.degraded ? "DMs only" : "subscribed") : `FAILED: ${webhook.detail}`}`);
    console.log(TAG, "connected", { channelId: saved.id, pageId: saved.pageId, commentsGranted, webhook: webhook.ok ? (webhook.degraded ? "degraded" : "full") : webhook.detail });

    return NextResponse.json({
      success: true,
      channel: { id: saved.id, name: saved.name, pageId: saved.pageId, token: mask(saved.token) },
      webhook: reported,
    });
  } catch (e) {
    console.error(TAG, "channel save failed", { pageId: chosen.id, error: e });
    return NextResponse.json({ ...errorBody(e) }, { status: 500 });
  }
});

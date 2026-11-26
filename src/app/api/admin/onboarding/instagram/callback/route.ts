import { requireRoleAdmin, currentUser } from "@/lib/auth";
import { errorMessage } from "@/lib/errors";
import { saveInstagramChannel, resolveIgAccountId, subscribeIgToApp, claimForConnect } from "@/lib/channels";
import { igRedirectUri, verifyState, exchangeIgCode, igLongLivedToken, IG_COMMENT_SCOPE, igScopesKey } from "@/lib/iglogin";
import { setSetting } from "@/lib/store";
import { popupHtml } from "@/lib/igpopup";
import { scoped } from "@/lib/routescope";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

const TAG = "[ig-login]";
const html = (r: { ok: boolean; warn?: boolean; error?: string; detail?: string }) =>
  new Response(popupHtml(r), { status: 200, headers: { "Content-Type": "text/html; charset=utf-8" } });

// GET — where Instagram sends the admin back after Business Login.
//
// Everything here runs inside the popup, so nothing may throw to a JSON error
// page nobody will read: every exit renders a small page that posts the outcome
// to the opener and closes.
export const GET = scoped(async (req: Request) => {
  if (!(await requireRoleAdmin())) return html({ ok: false, error: "Your session expired. Sign in again and retry." });
  const me = await currentUser();
  // scoped() makes impersonation read-only by refusing non-GET methods, and
  // this is a GET that saves a channel. Refused here, before the single-use
  // code is spent, so the platform owner cannot write into a customer's
  // workspace by finishing a connect while viewing it.
  if (me?.impersonating) return html({ ok: false, error: "Read-only while viewing as the platform owner. Leave impersonation to connect an account." });
  const actor = me?.email ?? "";
  const tenantId = me?.tenantId ?? "";

  const url = new URL(req.url);
  const code = url.searchParams.get("code");
  const state = url.searchParams.get("state") ?? "";

  // Cancelling and Instagram refusing outright (e.g. a scope this app isn't
  // approved for) both land here, and read identically unless they are split —
  // "Instagram didn't complete the connection: <Meta's sentence>" either way,
  // with no way to tell "I clicked cancel" from "this deployment is misconfigured".
  const errorCode = url.searchParams.get("error");
  const denied = url.searchParams.get("error_description") || errorCode;
  if (denied) {
    console.error(TAG, "authorize declined", { actor, errorCode, denied });
    if (errorCode === "access_denied") {
      return html({ ok: false, error: "You cancelled the Instagram sign-in — click Connect with Instagram again and approve every requested permission." });
    }
    if (errorCode === "invalid_scope") {
      return html({ ok: false, error: "This deployment is asking Instagram for a permission it isn't approved for yet, so Instagram refused the whole sign-in. Drop the unapproved scope from META_INSTAGRAM_SCOPES (no deploy needed) and try again." });
    }
    return html({ ok: false, error: `Instagram refused the connection (${denied}).` });
  }
  if (!code) return html({ ok: false, error: "Instagram sent us back without an authorization code. Please try again." });

  // Bound to this sign-in AND workspace and short-lived, so a callback URL
  // captured or replayed in someone else's session — or finished after
  // switching workspace — cannot attach an Instagram account here.
  const st = verifyState(state, actor, Date.now(), tenantId);
  if (!st.ok) {
    console.error(TAG, "state rejected", { actor, reason: st.reason });
    return html({ ok: false, error: `That connect link is no longer valid (${st.reason}). Start again from the Instagram page.` });
  }

  const short = await exchangeIgCode(code, igRedirectUri(req.url));
  if (!short.ok || !short.token) {
    console.error(TAG, "code exchange failed", { actor, error: short.error });
    return html({ ok: false, error: short.error || "Instagram wouldn't exchange the login code." });
  }
  console.log(TAG, "granted scopes", { actor, scopes: short.permissions ?? "(not reported)" });

  // The short-lived token dies within the hour. Storing it would hand over a
  // channel that stops working the same afternoon, so this is required.
  const long = await igLongLivedToken(short.token);
  if (!long.ok || !long.token) {
    console.error(TAG, "long-lived exchange failed", { actor, error: long.error });
    return html({ ok: false, error: `Instagram gave us a token that expires within the hour and wouldn't upgrade it (${long.error}). Nothing was saved.` });
  }
  const token = long.token;

  // Graph's own id, never a hand-typed or derived one: inbound webhooks match
  // entry.id exactly, so a wrong id silently drops every DM while sends keep
  // working — the failure this account has already been bitten by once.
  const live = await resolveIgAccountId(token);
  if (!live.id) {
    console.error(TAG, "account resolve failed", { actor, error: live.error });
    return html({ ok: false, error: `Connected, but Instagram wouldn't tell us which account it was (${live.error}). Nothing was saved.` });
  }

  // Reconnecting must update the row IN PLACE. A second row with the same
  // ig_user_id breaks inbound routing — getChannelByIgId does a .maybeSingle()
  // that errors on duplicates, so every DM would then fail to match.
  // Either id: a row written before the resolver was fixed holds the APP-SCOPED
  // id, so matching only the (correct) webhook id would miss it and insert a
  // second row — leaving the broken one behind to keep swallowing DMs.
  //
  // Only THIS workspace's row, though. getChannelByIgId is the inbound router
  // and matches across every business, so connecting an account another
  // workspace already had overwrote that workspace's channel and token. The
  // claim looks across businesses and refuses anybody else's.
  const claim = await claimForConnect("instagram", [live.id, live.appScopedId]);
  if (!claim.ok) {
    console.warn(TAG, "account refused", { actor, igUserId: live.id, status: claim.status });
    return html({ ok: false, error: claim.error });
  }
  const prior = claim.prior;
  if (prior) console.log(TAG, "updating existing channel in place", { channelId: prior.id, igUserId: live.id });

  try {
    const channel = await saveInstagramChannel({
      id: prior?.id,
      name: live.username ? `@${live.username}` : `Instagram ${live.id}`,
      igUserId: live.id,
      pageId: null,            // Instagram Login has no Page in the loop, and the runtime doesn't need one
      token,
      // Preserve what an admin already configured on a reconnect rather than
      // silently resetting the persona, KB topic or on/off state.
      agentId: prior?.agentId ?? null,
      ...(prior ? { kbTag: prior.kbTag, active: prior.active, isDefault: prior.isDefault } : {}),
    });
    // Without this Meta delivers no DM or comment events at all — the channel
    // would look connected and stay permanently silent.
    const webhook = await subscribeIgToApp(channel.igUserId ?? live.id, token);

    // Remember what Instagram actually granted. An account can subscribe to the
    // `comments` field successfully while lacking the permission to receive it,
    // so the subscription is not evidence — this list is.
    const granted = short.permissions ?? null;
    if (granted?.length) {
      await setSetting(igScopesKey(channel.id), granted).catch(e => console.error(TAG, "could not store granted scopes", e));
    }
    // null means Meta didn't report the list — unknown, not missing.
    const commentsGranted = granted?.length ? granted.includes(IG_COMMENT_SCOPE) : null;
    console.log(TAG, "connected", { actor, channelId: channel.id, igUserId: channel.igUserId, granted, commentsGranted, webhook: webhook.ok ? (webhook.degraded ? "degraded" : "full") : webhook.detail });

    if (!webhook.ok) {
      return html({ ok: true, warn: true, detail: `The account is saved, but Meta refused to switch on message delivery, so no DM will reach Live Chat yet: ${webhook.detail}` });
    }
    if (webhook.degraded) return html({ ok: true, warn: true, detail: webhook.detail });
    if (commentsGranted === false) {
      return html({ ok: true, warn: true, detail: `@${live.username ?? live.id} is connected and DMs will arrive — but comment access wasn't granted, so comment-to-DM rules can never fire on this account. Connect again and leave every permission switched on at Instagram's screen.` });
    }
    return html({ ok: true, detail: `@${live.username ?? live.id} is connected and receiving.` });
  } catch (e) {
    console.error(TAG, "channel save failed", { actor, igUserId: live.id, error: e });
    return html({ ok: false, error: errorMessage(e) });
  }
});

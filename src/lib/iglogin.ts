// ── Business Login for Instagram ──────────────────────────────────────────────
// The connect flow for "Instagram API with Instagram Login" — a DIFFERENT Meta
// product from Facebook Login for Business, with its own app id, its own secret,
// its own permission family and its own OAuth endpoints:
//
//                    Facebook Login for Business   Business Login for Instagram
//   authorize        facebook.com/dialog/oauth     instagram.com/oauth/authorize
//   exchange         graph.facebook.com/oauth      api.instagram.com/oauth/access_token
//   app id           META_WA_APP_ID                INSTAGRAM_APP_ID
//   secret           META_APP_SECRET               INSTAGRAM_APP_SECRET
//   permissions      instagram_basic, pages_*      instagram_business_*
//   mechanism        FB.login() popup              redirect + callback
//
// This matters because the two are not interchangeable and the failure is
// silent: the Instagram permissions this app needs (instagram_business_basic,
// instagram_business_manage_messages, instagram_business_manage_comments) cannot
// even be SELECTED in a Facebook Login for Business configuration — the picker
// returns "No matching results" — so that flow would grant nothing while Meta
// still showed its own success screen.
//
// The runtime was already on this side of the line: lib/instagram.ts sends via
// graph.instagram.com, and channels.ts resolves + subscribes there too. Only
// onboarding was missing — connecting an account meant an admin pasting an
// IGSID and a hand-made token, which nobody but the operator can do.

import { createHmac, timingSafeEqual } from "crypto";

const AUTH_HOST = "https://www.instagram.com";
const TOKEN_HOST = "https://api.instagram.com";
const GRAPH = "https://graph.instagram.com";

// The three permissions Meta lists as required for the Instagram API use case.
// Overridable because a scope the app is not approved for makes Instagram reject
// the WHOLE authorize — so while instagram_business_manage_comments is still in
// review, connecting must be able to drop it without a deploy.
export const IG_SCOPES = ((process.env.INSTAGRAM_SCOPES || process.env.META_INSTAGRAM_SCOPES || "").trim() ||
  "instagram_business_basic,instagram_business_manage_messages,instagram_business_manage_comments")
  .split(",").map(s => s.trim()).filter(Boolean);

// The permission that decides whether comment webhooks are ever delivered.
// Worth naming: subscribing an account to the `comments` field SUCCEEDS without
// it — /subscribed_apps happily reports ["messages","comments"] — and Meta then
// silently delivers only messages. So the subscription is not evidence, and the
// grant list Meta returns at token exchange is the only honest answer.
export const IG_COMMENT_SCOPE = "instagram_business_manage_comments";

/** Where a channel's granted scopes are remembered (wa_settings). */
export const igScopesKey = (channelId: string) => `ig_scopes:${channelId}`;

/** Where a channel's last successful token refresh is remembered (wa_settings). */
export const igTokenRefreshedKey = (channelId: string) => `ig_token_refreshed_at:${channelId}`;

// INSTAGRAM_APP_ID / INSTAGRAM_APP_SECRET are the names this repo already uses:
// the Instagram webhook verifies its X-Hub-Signature-256 with
// INSTAGRAM_APP_SECRET. There is ONE Instagram app, so onboarding must read the
// same variables rather than inventing a parallel META_INSTAGRAM_* pair that has
// to be kept in sync with them — one app secret under two names is a silent
// mismatch waiting to happen. The META_-prefixed spellings are still accepted
// because the SaaS build uses them.
const env = (...names: string[]) => {
  for (const n of names) {
    const v = (process.env[n] || "").trim();
    if (v) return v;
  }
  return "";
};

export const igAppId = () => env("INSTAGRAM_APP_ID", "META_INSTAGRAM_APP_ID");
const igAppSecret = () => env("INSTAGRAM_APP_SECRET", "META_INSTAGRAM_APP_SECRET");

export function igLoginReady(): boolean {
  return !!igAppId() && !!igAppSecret();
}

/** Which env vars are absent, for a message that names the fix. */
export function igLoginMissing(): string[] {
  return [!igAppId() && "INSTAGRAM_APP_ID", !igAppSecret() && "INSTAGRAM_APP_SECRET"].filter(Boolean) as string[];
}

// Meta matches the redirect URI EXACTLY against the whitelist, so it must be
// byte-identical between /start and /callback. Deriving it from the incoming
// request keeps preview deployments working; the env var pins it when the app
// sits behind a proxy that rewrites the host.
export function igRedirectUri(requestUrl: string): string {
  const pinned = env("INSTAGRAM_REDIRECT_URI", "META_INSTAGRAM_REDIRECT_URI");
  if (pinned) return pinned.replace(/\/+$/, "");
  return `${new URL(requestUrl).origin}/api/admin/onboarding/instagram/callback`;
}

// ── CSRF state ────────────────────────────────────────────────────────────────
// The callback runs in the admin's own session, so without this an attacker
// could hand a signed-in admin a callback URL carrying the ATTACKER's code and
// silently bind their Instagram account to this workspace. The state is bound to
// the acting admin AND the workspace they started from, expires, and is
// compared in constant time.
//
// The workspace matters on its own: an email is not a business. The platform
// owner can switch which workspace they are viewing between /start and
// /callback, and a person can hold logins in two workspaces — a state bound to
// the email alone let an account connected from one workspace land in another.
const STATE_TTL_MS = 10 * 60_000;

function stateKey(): string {
  const k = process.env.ADMIN_JWT_SECRET || "";
  if (!k) throw new Error("ADMIN_JWT_SECRET is required to sign the Instagram login state");
  return k;
}
const sign = (payload: string) => createHmac("sha256", stateKey()).update(payload).digest("base64url");

/**
 * `actor` is the signed-in admin's email and `tenantId` the workspace the
 * connect was started from — the state is worthless in any other session or
 * workspace. The tenant goes FIRST, before a ":" it cannot contain (a uuid), so
 * the email can still be everything up to the last dot.
 */
export function signState(actor: string, nowMs: number, tenantId = ""): string {
  const payload = `${tenantId}:${actor}.${nowMs}`;
  return `${Buffer.from(payload).toString("base64url")}.${sign(payload)}`;
}

export function verifyState(state: string, actor: string, nowMs: number, tenantId = ""): { ok: boolean; reason?: string } {
  const parts = (state || "").split(".");
  if (parts.length !== 2) return { ok: false, reason: "malformed" };
  let payload: string;
  try { payload = Buffer.from(parts[0], "base64url").toString("utf8"); } catch { return { ok: false, reason: "malformed" }; }
  const expected = sign(payload);
  const a = Buffer.from(parts[1]);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !timingSafeEqual(a, b)) return { ok: false, reason: "bad signature" };
  const colon = payload.indexOf(":");
  if (colon < 0) return { ok: false, reason: "malformed" };
  const signedTenant = payload.slice(0, colon);
  const rest = payload.slice(colon + 1);
  // The email is everything before the LAST dot — addresses contain dots.
  const cut = rest.lastIndexOf(".");
  const signedActor = cut < 0 ? "" : rest.slice(0, cut);
  const issued = cut < 0 ? "" : rest.slice(cut + 1);
  if (signedActor !== actor) return { ok: false, reason: "different sign-in" };
  if (signedTenant !== tenantId) return { ok: false, reason: "different workspace" };
  const at = Number(issued);
  if (!Number.isFinite(at) || nowMs - at > STATE_TTL_MS || at - nowMs > 60_000) return { ok: false, reason: "expired" };
  return { ok: true };
}

// ── OAuth ─────────────────────────────────────────────────────────────────────
export function igAuthorizeUrl(redirectUri: string, state: string): string {
  const u = new URL(`${AUTH_HOST}/oauth/authorize`);
  u.searchParams.set("client_id", igAppId());
  u.searchParams.set("redirect_uri", redirectUri);
  u.searchParams.set("response_type", "code");
  u.searchParams.set("scope", IG_SCOPES.join(","));
  u.searchParams.set("state", state);
  return u.toString();
}

export interface IgTokenResult { ok: boolean; token?: string; userId?: string; permissions?: string[]; expiresIn?: number; error?: string }

/** Authorization code → SHORT-lived Instagram user token (about an hour). */
export async function exchangeIgCode(code: string, redirectUri: string): Promise<IgTokenResult> {
  if (!igLoginReady()) return { ok: false, error: `Instagram login isn't configured — missing ${igLoginMissing().join(" + ")}` };
  try {
    const body = new URLSearchParams({
      client_id: igAppId(),
      client_secret: igAppSecret(),
      grant_type: "authorization_code",
      redirect_uri: redirectUri,
      // Instagram appends #_ to the code in the browser fragment; strip it.
      code: code.replace(/#_$/, ""),
    });
    const r = await fetch(`${TOKEN_HOST}/oauth/access_token`, {
      method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: body.toString(),
    });
    const j = await r.json().catch(() => null) as
      { access_token?: string; user_id?: string | number; permissions?: string[] | string; error_message?: string; error?: { message?: string } } | null;
    if (!r.ok || !j?.access_token) {
      return { ok: false, error: j?.error_message || j?.error?.message || `Instagram token exchange failed (${r.status})` };
    }
    const perms = Array.isArray(j.permissions) ? j.permissions
      : typeof j.permissions === "string" ? j.permissions.split(",").map(s => s.trim()).filter(Boolean)
      : undefined;
    return { ok: true, token: j.access_token, userId: j.user_id != null ? String(j.user_id) : undefined, permissions: perms };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : "Instagram token exchange error" };
  }
}

/**
 * Short-lived → long-lived (60 days). Required, not an optimisation: the short
 * token dies within the hour, so storing it would give the account a channel
 * that stops working the same afternoon.
 */
export async function igLongLivedToken(shortToken: string): Promise<IgTokenResult> {
  if (!igAppSecret()) return { ok: false, error: "META_INSTAGRAM_APP_SECRET is not set" };
  try {
    const u = new URL(`${GRAPH}/access_token`);
    u.searchParams.set("grant_type", "ig_exchange_token");
    u.searchParams.set("client_secret", igAppSecret());
    u.searchParams.set("access_token", shortToken);
    const r = await fetch(u, { cache: "no-store" });
    const j = await r.json().catch(() => null) as { access_token?: string; expires_in?: number; error?: { message?: string } } | null;
    if (!r.ok || !j?.access_token) return { ok: false, error: j?.error?.message || `Long-lived exchange failed (${r.status})` };
    return { ok: true, token: j.access_token, expiresIn: j.expires_in };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : "Long-lived exchange error" };
  }
}

/**
 * Extend a long-lived token by another 60 days.
 *
 * This is not an optimisation, it is the difference between an Instagram channel
 * that keeps working and one that stops dead about two months after it was
 * connected. A long-lived Instagram token lasts 60 days and nothing about its
 * death is visible: the row still says connected, sends start failing with an
 * OAuth error nobody reads, and inbound simply stops. Meta's own answer is this
 * endpoint — call it on a schedule and the token never expires.
 *
 * Meta requires the token to be at least 24 hours old and not yet expired, so a
 * freshly connected account is refused for its first day. That is fine: the
 * sweep runs continuously and picks it up long before day 60.
 */
export async function refreshIgToken(longLivedToken: string): Promise<IgTokenResult> {
  if (!longLivedToken) return { ok: false, error: "No token to refresh" };
  try {
    const u = new URL(`${GRAPH}/refresh_access_token`);
    u.searchParams.set("grant_type", "ig_refresh_token");
    u.searchParams.set("access_token", longLivedToken);
    const r = await fetch(u, { cache: "no-store" });
    const j = await r.json().catch(() => null) as { access_token?: string; expires_in?: number; error?: { message?: string } } | null;
    if (!r.ok || !j?.access_token) return { ok: false, error: j?.error?.message || `Token refresh failed (${r.status})` };
    return { ok: true, token: j.access_token, expiresIn: j.expires_in };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : "Token refresh error" };
  }
}

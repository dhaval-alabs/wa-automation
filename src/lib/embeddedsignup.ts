// Meta WhatsApp Embedded Signup — connect numbers from inside the portal.
//
// Flow:
//   1. Frontend opens FB.login({ config_id, response_type: 'code', ... }) via
//      embedded-signup-client.ts. The Meta popup returns an authorization
//      `code`, and a `message` event carries sessionInfo { waba_id,
//      phone_number_id }. The coexistence variant shows a QR code instead of
//      OTP registration — the user scans it from their WhatsApp Business phone
//      app and the number keeps working there too.
//   2. Frontend POSTs { code, wabaId, phoneNumberId, name, coex } to
//      /api/admin/onboarding/whatsapp.
//   3. This module exchanges the code for a business token and subscribes our
//      app to the WABA's webhooks. The route persists the result via
//      saveChannel.
//
// Requires env: META_WA_APP_ID (the same app id the client SDK uses) and
// META_APP_SECRET (App Dashboard → Settings → Basic — already used by the
// Messenger webhook signature check).

const GRAPH = `https://graph.facebook.com/${process.env.META_GRAPH_VERSION || "v22.0"}`;

export interface ExchangeResult {
  ok: boolean;
  token?: string;
  error?: string;
}

// Exchange the Embedded Signup authorization code for a business access token.
export async function exchangeSignupCode(code: string): Promise<ExchangeResult> {
  const appId = process.env.META_WA_APP_ID;
  const appSecret = process.env.META_APP_SECRET;
  if (!appId || !appSecret) return { ok: false, error: "META_WA_APP_ID / META_APP_SECRET not configured" };
  if (!code) return { ok: false, error: "Missing signup code" };

  const url = new URL(`${GRAPH}/oauth/access_token`);
  url.searchParams.set("client_id", appId);
  url.searchParams.set("client_secret", appSecret);
  url.searchParams.set("code", code);

  try {
    const r = await fetch(url, { method: "GET" });
    const j = await r.json();
    if (!r.ok || !j.access_token) {
      return { ok: false, error: j.error?.message || `Token exchange failed (${r.status})` };
    }
    return { ok: true, token: j.access_token as string };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : "Token exchange error" };
  }
}

// Subscribe our app to the WABA so inbound messages hit our webhook.
export async function subscribeWaba(wabaId: string, token: string): Promise<{ ok: boolean; error?: string }> {
  if (!wabaId || !token) return { ok: false, error: "Missing wabaId / token" };
  try {
    const r = await fetch(`${GRAPH}/${wabaId}/subscribed_apps`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}` },
    });
    const j = await r.json();
    if (!r.ok || j.success === false) return { ok: false, error: j.error?.message || `Subscribe failed (${r.status})` };
    return { ok: true };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : "Subscribe error" };
  }
}

// Register the phone number on Cloud API. NEW numbers only — a coexistence
// number is registered by the QR-scan flow itself and /register fails on it.
export async function registerPhone(phoneNumberId: string, token: string, pin?: string): Promise<{ ok: boolean; error?: string }> {
  if (!phoneNumberId || !token) return { ok: false, error: "Missing phoneNumberId / token" };
  try {
    const r = await fetch(`${GRAPH}/${phoneNumberId}/register`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ messaging_product: "whatsapp", pin: pin || "000000" }),
    });
    const j = await r.json();
    if (!r.ok) return { ok: false, error: j.error?.message || `Register failed (${r.status})` };
    return { ok: true };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : "Register error" };
  }
}

// ── Facebook Page (Messenger) ────────────────────────────────────────────────

/**
 * Short-lived user token → long-lived (about 60 days).
 *
 * A PAGE token inherits the lifetime of the user token it was derived from, so
 * this has to run BEFORE /me/accounts — afterwards is too late, the Page tokens
 * are already minted from the short one and expire with it. Best-effort: a no-op
 * for a token that is already long-lived, and a failure here must never block a
 * connect that would otherwise work.
 */
export async function exchangeForLongLivedToken(shortToken: string): Promise<ExchangeResult> {
  const appId = process.env.META_WA_APP_ID;
  const appSecret = process.env.META_APP_SECRET;
  if (!appId || !appSecret) return { ok: false, error: "META_WA_APP_ID / META_APP_SECRET not configured" };
  if (!shortToken) return { ok: false, error: "Missing token" };
  const url = new URL(`${GRAPH}/oauth/access_token`);
  url.searchParams.set("grant_type", "fb_exchange_token");
  url.searchParams.set("client_id", appId);
  url.searchParams.set("client_secret", appSecret);
  url.searchParams.set("fb_exchange_token", shortToken);
  try {
    const r = await fetch(url, { method: "GET" });
    const j = await r.json();
    if (!r.ok || !j.access_token) return { ok: false, error: j.error?.message || `Long-lived exchange failed (${r.status})` };
    return { ok: true, token: j.access_token as string };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : "Long-lived exchange error" };
  }
}

// The permission behind comment events on a Page. Named for the same reason as
// the Instagram one: a Page can be subscribed to `feed` without it, so the
// subscription is not proof that anything will arrive.
export const FB_COMMENT_SCOPE = "pages_read_user_content";

/** Where a Page channel's granted scopes are remembered (wa_settings). */
export const fbScopesKey = (channelId: string) => `fb_scopes:${channelId}`;

/**
 * What Meta ACTUALLY granted this login.
 *
 * Meta shows the same "connected" success screen whether or not it granted the
 * permissions the flow asked for: until a permission clears App Review it is
 * granted only to accounts holding a role on the app, and everyone else gets the
 * consent UI, a valid token, and nothing. This is the read that tells them apart.
 *
 * NULL means the probe itself failed — "we couldn't check" must never be mistaken
 * for "we checked and nothing was granted", because only the latter justifies
 * blaming our own configuration.
 */
export async function grantedScopes(token: string): Promise<string[] | null> {
  try {
    const r = await fetch(`${GRAPH}/me/permissions`, { headers: { Authorization: `Bearer ${token}` } });
    const j = await r.json();
    if (!r.ok) return null;
    return ((j.data ?? []) as { permission?: string; status?: string }[])
      .filter(p => p.status === "granted" && p.permission)
      .map(p => p.permission as string)
      .sort();
  } catch { return null; }
}

/**
 * The sentence to show when Meta granted nothing in a permission family, or null
 * when there is nothing to say — either something WAS granted, or the probe
 * failed and we refuse to guess. Never blames the person connecting, because
 * this is never theirs to fix.
 */
export function noGrantMessage(scopes: string[] | null, prefix: string, channel: string): string | null {
  if (scopes === null) return null;                             // couldn't check — say nothing
  if (scopes.some(s => s.startsWith(prefix))) return null;      // granted — a different problem
  return `Meta finished the connection but granted no ${channel} permission, so there's nothing to set up. That's this Meta app's App Review status or configuration — not something you can change on your side. “Add Page” manually still works meanwhile.`;
}

/**
 * Page ids the token was granted access to, from its granular_scopes.
 *
 * Meta's consent screen offers "Opt in to current Pages only", and a token
 * scoped that way can return an EMPTY /me/accounts while the Page was plainly
 * ticked. The selected ids live in the token's granular_scopes, which
 * debug_token returns. Null means the probe failed, so the caller must not read
 * it as "no Pages".
 */
export async function granularPageTargets(token: string): Promise<string[] | null> {
  const appId = process.env.META_WA_APP_ID, appSecret = process.env.META_APP_SECRET;
  if (!token || !appId || !appSecret) return null;
  try {
    const u = new URL(`${GRAPH}/debug_token`);
    u.searchParams.set("input_token", token);
    u.searchParams.set("access_token", `${appId}|${appSecret}`);
    const r = await fetch(u, { cache: "no-store" });
    const j = await r.json().catch(() => null) as {
      data?: { granular_scopes?: { scope?: string; target_ids?: string[] }[] };
    } | null;
    const granular = j?.data?.granular_scopes;
    if (!r.ok || !Array.isArray(granular)) return null;
    const ids = new Set<string>();
    for (const g of granular) {
      if (!g?.scope?.startsWith("pages_")) continue;
      for (const id of g.target_ids ?? []) if (id) ids.add(String(id));
    }
    return [...ids];
  } catch { return null; }
}

/** The Pages this login can act on, each with its OWN token. */
export async function resolveFacebookPages(
  userToken: string,
): Promise<{ ok: boolean; pages?: { id: string; name: string; token: string }[]; error?: string }> {
  if (!userToken) return { ok: false, error: "Missing token" };
  try {
    const url = new URL(`${GRAPH}/me/accounts`);
    url.searchParams.set("fields", "id,name,access_token");
    url.searchParams.set("limit", "100");
    const r = await fetch(url, { headers: { Authorization: `Bearer ${userToken}` } });
    const j = await r.json();
    if (!r.ok) return { ok: false, error: j.error?.message || `Page lookup failed (${r.status})` };

    // Two traps here, both of which end as "no Page found" while Meta's own
    // dialog just listed the Pages:
    //
    //  1. Requiring an INLINE access_token on every row. /me/accounts does not
    //     always carry one — a Page reached through a Business portfolio commonly
    //     comes back as id + name + tasks and nothing else — so three listed
    //     Pages can filter down to zero.
    //  2. Ignoring an asset-scoped grant ("Opt in to current Pages only"), whose
    //     Page ids live in granular_scopes and may not appear in /me/accounts.
    //
    // So collect CANDIDATE ids from both sources, then get each Page's own token
    // — inline if Meta supplied it, otherwise straight from the Page.
    const listed = (j.data as { id?: string; name?: string; access_token?: string }[] | undefined) ?? [];
    const candidates = new Map<string, { name?: string; token?: string }>();
    for (const p of listed) if (p.id) candidates.set(String(p.id), { name: p.name, token: p.access_token });
    for (const id of (await granularPageTargets(userToken)) ?? []) if (!candidates.has(id)) candidates.set(id, {});

    const pages = (await Promise.all([...candidates].map(async ([id, hint]) => {
      if (hint.token) return { id, name: hint.name || `Page ${id}`, token: hint.token };
      try {
        const pr = await fetch(`${GRAPH}/${encodeURIComponent(id)}?fields=id,name,access_token`, {
          headers: { Authorization: `Bearer ${userToken}` }, cache: "no-store",
        });
        const pj = await pr.json().catch(() => null) as { id?: string; name?: string; access_token?: string } | null;
        if (!pr.ok || !pj?.access_token) return null;
        return { id: String(pj.id ?? id), name: pj.name || hint.name || `Page ${id}`, token: pj.access_token };
      } catch { return null; }
    }))).filter((p): p is { id: string; name: string; token: string } => !!p);

    if (pages.length) return { ok: true, pages };

    // "You have no Page" and "Meta listed Pages but issued no token for any of
    // them" need completely different fixes, so never report one as the other.
    if (candidates.size) {
      const names = [...candidates].map(([id, h]) => h.name || id).join(", ");
      return { ok: false, error: `Facebook listed ${candidates.size} Page${candidates.size === 1 ? "" : "s"} (${names}) but would not issue an access token for any of them. That usually means the Page is owned by a business portfolio this login only has partial access to — open Meta Business settings and give this account a Page role with messaging and moderation tasks.` };
    }
    return { ok: false, error: "No Facebook Page found on this account — you need a Page you manage, with a role that can read and reply to its messages." };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : "Page lookup error" };
  }
}

/**
 * The ad accounts a Facebook login can act on (Meta Ads "Connect with
 * Facebook"). ads_read / ads_management are Facebook Login for Business
 * permissions, so a business grants its own ad account in the popup.
 *
 * An empty list has two causes that need opposite fixes — no ads permission
 * granted at all, or permission granted with no account ticked — so the
 * message says which one it is.
 */
export async function resolveAdAccounts(
  token: string,
): Promise<{ ok: boolean; accounts?: { id: string; name: string; currency?: string }[]; error?: string }> {
  if (!token) return { ok: false, error: "Missing Facebook login" };
  try {
    const url = new URL(`${GRAPH}/me/adaccounts`);
    url.searchParams.set("fields", "account_id,name,currency,account_status");
    url.searchParams.set("limit", "200");
    const r = await fetch(url, { headers: { Authorization: `Bearer ${token}` }, cache: "no-store" });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) return { ok: false, error: j.error?.message || `Ad account lookup failed (${r.status})` };
    const accounts = ((j.data ?? []) as { account_id?: string; name?: string; currency?: string }[])
      .filter(a => a.account_id && /^\d{1,30}$/.test(a.account_id))
      .map(a => ({ id: a.account_id as string, name: a.name || `act_${a.account_id}`, currency: a.currency }));
    if (!accounts.length) {
      const scopes = await grantedScopes(token);
      const granted = scopes?.some(s => s.startsWith("ads_"));
      return {
        ok: false,
        error: scopes && !granted
          ? "Facebook finished the sign-in but granted no ads permission, so there is no ad account to connect. Click Connect with Facebook again and leave the ads permissions switched on."
          : "Facebook shared no ad account with us. Click Connect with Facebook again and tick the ad account on the \"Choose ad accounts\" step. If it still isn't listed, the account belongs to a business portfolio your Facebook login has no role in.",
      };
    }
    return { ok: true, accounts };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : "Ad account lookup error" };
  }
}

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

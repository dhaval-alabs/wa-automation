// Client-side Meta Embedded Signup launcher. Loads the Facebook JS SDK once,
// then opens the Meta-hosted popup INSIDE the portal — the admin authenticates
// with the company Meta account and never visits Business Manager. The popup
// returns an authorization `code` (plus a sessionInfo message with waba_id +
// phone_number_id) which the caller POSTs to /api/admin/onboarding/whatsapp.
//
// Requires (public) env — see docs/coexistence.md for the Meta app setup:
//   NEXT_PUBLIC_META_APP_ID                      (same app as META_WA_APP_ID)
//   NEXT_PUBLIC_META_EMBEDDED_SIGNUP_CONFIG_ID   (WhatsApp ES configuration)
//   NEXT_PUBLIC_META_MESSENGER_CONFIG_ID         (Facebook Page configuration)
//   NEXT_PUBLIC_META_ADS_CONFIG_ID               (Meta Ads configuration: ads_read + ads_management)
//   NEXT_PUBLIC_META_GRAPH_VERSION               (optional, defaults v22.0)

const GRAPH_VERSION = process.env.NEXT_PUBLIC_META_GRAPH_VERSION || "v22.0";
const APP_ID = process.env.NEXT_PUBLIC_META_APP_ID;
const WA_CONFIG_ID = process.env.NEXT_PUBLIC_META_EMBEDDED_SIGNUP_CONFIG_ID;
const FB_CONFIG_ID = process.env.NEXT_PUBLIC_META_MESSENGER_CONFIG_ID;
const ADS_CONFIG_ID = process.env.NEXT_PUBLIC_META_ADS_CONFIG_ID;

interface FbLoginResponse { authResponse?: { code?: string; accessToken?: string } | null; status?: string }
interface FbLoginOptions {
  config_id: string;
  // Omit both to get the SDK's default response — a short-lived USER token. Set
  // them to ask for an authorization code instead, which only a "Business" login
  // variation can issue usefully (see launchFacebookSignup).
  response_type?: "code";
  override_default_response_type?: boolean;
  extras?: Record<string, unknown>;
}
interface FbSdk {
  init(opts: { appId: string; autoLogAppEvents?: boolean; xfbml?: boolean; version: string }): void;
  login(cb: (r: FbLoginResponse) => void, opts: FbLoginOptions): void;
}
declare global {
  interface Window { FB?: FbSdk; fbAsyncInit?: () => void }
}

export const whatsappSignupReady = () => !!APP_ID && !!WA_CONFIG_ID;
export const facebookSignupReady = () => !!APP_ID && !!FB_CONFIG_ID;

export const adsSignupReady = () => !!APP_ID && !!ADS_CONFIG_ID;
export const adsSignupMissing = (): string[] =>
  [!APP_ID && "NEXT_PUBLIC_META_APP_ID", !ADS_CONFIG_ID && "NEXT_PUBLIC_META_ADS_CONFIG_ID"].filter(Boolean) as string[];

export const facebookSignupMissing = (): string[] =>
  [!APP_ID && "NEXT_PUBLIC_META_APP_ID", !FB_CONFIG_ID && "NEXT_PUBLIC_META_MESSENGER_CONFIG_ID"].filter(Boolean) as string[];

// Which NEXT_PUBLIC_* values are absent (unset OR empty — both are baked into
// the client bundle at build time, so fixing them requires a redeploy).
export const whatsappSignupMissing = (): string[] =>
  [!APP_ID && "NEXT_PUBLIC_META_APP_ID", !WA_CONFIG_ID && "NEXT_PUBLIC_META_EMBEDDED_SIGNUP_CONFIG_ID"].filter(Boolean) as string[];

// Preview mode (NEXT_PUBLIC_META_PREVIEW=1): render the connect buttons even
// before the Meta app is configured, so their placement is visible. Clicking
// shows a "setup pending" message rather than launching.
export const metaPreview = () => process.env.NEXT_PUBLIC_META_PREVIEW === "1";

// Signup flavours:
//  • "new"  — register a fresh (or API-only) number inside the popup (default).
//  • "coex" — coexistence: connect a number that STAYS on the WhatsApp Business
//    phone app. The popup shows a QR code the user scans from the app; chats and
//    the app keep working, and the number additionally becomes usable via Cloud
//    API. Meta only supports this direction (app → API), never API → app.
export type WaSignupVariant = "new" | "coex";

// extras passed to FB.login — pure so the variant mapping is unit-testable.
export function signupExtras(variant: WaSignupVariant): { setup: Record<string, never>; featureType: string; sessionInfoVersion: string } {
  return {
    setup: {},
    featureType: variant === "coex" ? "whatsapp_business_app_onboarding" : "",
    sessionInfoVersion: "3",
  };
}

let sdkPromise: Promise<void> | null = null;
function loadSdk(): Promise<void> {
  if (typeof window === "undefined") return Promise.reject(new Error("Not in a browser"));
  if (window.FB) return Promise.resolve();
  if (!APP_ID) return Promise.reject(new Error("NEXT_PUBLIC_META_APP_ID is not set"));
  if (sdkPromise) return sdkPromise;
  sdkPromise = new Promise<void>((resolve, reject) => {
    window.fbAsyncInit = () => {
      window.FB!.init({ appId: APP_ID!, autoLogAppEvents: true, xfbml: false, version: GRAPH_VERSION });
      resolve();
    };
    const s = document.createElement("script");
    s.src = "https://connect.facebook.net/en_US/sdk.js";
    s.async = true; s.defer = true; s.crossOrigin = "anonymous";
    s.onerror = () => { sdkPromise = null; reject(new Error("Failed to load the Facebook SDK")); };
    document.body.appendChild(s);
  });
  return sdkPromise;
}

// WhatsApp Embedded Signup → { code, wabaId, phoneNumberId }.
export async function launchWhatsAppSignup(variant: WaSignupVariant = "new"): Promise<{ code: string; wabaId: string; phoneNumberId: string }> {
  await loadSdk();
  if (!WA_CONFIG_ID) throw new Error("WhatsApp Embedded Signup is not configured yet");
  return new Promise((resolve, reject) => {
    const session: { wabaId?: string; phoneNumberId?: string } = {};
    const seen: string[] = [];   // WA_EMBEDDED_SIGNUP events, for diagnosis on failure
    const onMessage = (event: MessageEvent) => {
      // https + exact facebook.com or a *.facebook.com subdomain — never a
      // lookalike like "evilfacebook.com", and never a throw: opaque origins
      // ("null" from sandboxed iframes) would crash a bare new URL().
      if (typeof event.origin !== "string") return;
      let origin: URL;
      try { origin = new URL(event.origin); } catch { return; }
      if (origin.protocol !== "https:" || !/(^|\.)facebook\.com$/.test(origin.hostname)) return;
      try {
        const data = typeof event.data === "string" ? JSON.parse(event.data) : event.data;
        if (data?.type === "WA_EMBEDDED_SIGNUP") {
          seen.push(String(data?.event ?? "?"));
          // Accumulate — waba_id and phone_number_id can arrive in separate messages.
          if (data?.data?.waba_id) session.wabaId = data.data.waba_id;
          if (data?.data?.phone_number_id) session.phoneNumberId = data.data.phone_number_id;
        }
      } catch { /* non-JSON message from the popup — ignore */ }
    };
    window.addEventListener("message", onMessage);
    window.FB!.login((response) => {
      const code = response?.authResponse?.code;
      if (!code) { window.removeEventListener("message", onMessage); return reject(new Error("Sign-up was cancelled")); }
      // The WA_EMBEDDED_SIGNUP sessionInfo message can land a beat AFTER the
      // FB.login callback fires (a known ES race) — poll briefly for it instead
      // of checking once, so a completed flow isn't wrongly rejected.
      const start = Date.now();
      const poll = () => {
        if (session.wabaId && session.phoneNumberId) {
          window.removeEventListener("message", onMessage);
          return resolve({ code, wabaId: session.wabaId, phoneNumberId: session.phoneNumberId });
        }
        if (Date.now() - start > 5000) {
          window.removeEventListener("message", onMessage);
          if (typeof console !== "undefined") console.warn("[EmbeddedSignup] no account details after 5s — WA_EMBEDDED_SIGNUP events seen:", seen, "partial session:", session);
          return reject(new Error("Meta did not return the WhatsApp account details — please complete the whole flow"));
        }
        setTimeout(poll, 120);
      };
      poll();
    }, {
      config_id: WA_CONFIG_ID,
      response_type: "code",
      override_default_response_type: true,
      extras: signupExtras(variant),
    });
  });
}

// Facebook Login for Business → a short-lived USER access token.
//
// Returns a token, NOT an authorization code, and the reason is worth writing
// down because Meta's error names the wrong thing. A Messenger configuration is
// a "General" login variation (Meta will not let a variation change after the
// configuration is created), and a General configuration issues an ORDINARY
// Facebook Login code — which must be redeemed against the SAME redirect_uri the
// dialog used. Only a "Business" variation issues the business-login code that
// /oauth/access_token accepts with nothing but client_id + client_secret, which
// is all exchangeSignupCode sends. So asking for a code fails with
//
//   "Error validating verification code. Please make sure your redirect_uri is
//    identical to the one you used in the OAuth dialog request" (100 / 36008)
//
// — literally true, and indistinguishable from a domain misconfiguration.
//
// Taking the token the SDK returns by default sidesteps the exchange entirely.
// The server upgrades it to a long-lived one and derives the Page tokens from it,
// so this token is in the browser for one POST and the PAGE tokens never are.
export async function launchFacebookSignup(): Promise<{ token: string }> {
  await loadSdk();
  if (!FB_CONFIG_ID) throw new Error("Facebook Page sign-up is not configured yet");
  return new Promise((resolve, reject) => {
    window.FB!.login((response) => {
      const token = response?.authResponse?.accessToken;
      if (!token) return reject(new Error("Sign-in was cancelled, or no Page access was granted"));
      resolve({ token });
    }, { config_id: FB_CONFIG_ID });
  });
}

// Meta Ads → the popup's code (a System-user access token configuration) or, failing that,
// the login it returned. Whichever arrives goes to /api/admin/meta/connect, which
// lists the ad accounts server-side and ALWAYS asks which one — a closed popup
// can still return a login, so nothing is connected from this alone.
export async function launchAdsSignup(): Promise<{ code?: string; token?: string }> {
  await loadSdk();
  if (!ADS_CONFIG_ID) throw new Error("Meta Ads sign-in is not configured yet");
  return new Promise((resolve, reject) => {
    window.FB!.login((response) => {
      const code = response?.authResponse?.code;
      const token = response?.authResponse?.accessToken;
      if (code) return resolve({ code });
      if (token) return resolve({ token });
      reject(new Error("Sign-in was cancelled, or no ad account access was granted"));
    }, { config_id: ADS_CONFIG_ID, response_type: "code", override_default_response_type: true });
  });
}

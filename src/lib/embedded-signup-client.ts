// Client-side Meta Embedded Signup launcher. Loads the Facebook JS SDK once,
// then opens the Meta-hosted popup INSIDE the portal — the admin authenticates
// with the company Meta account and never visits Business Manager. The popup
// returns an authorization `code` (plus a sessionInfo message with waba_id +
// phone_number_id) which the caller POSTs to /api/admin/onboarding/whatsapp.
//
// Requires (public) env — see docs/coexistence.md for the Meta app setup:
//   NEXT_PUBLIC_META_APP_ID                      (same app as META_WA_APP_ID)
//   NEXT_PUBLIC_META_EMBEDDED_SIGNUP_CONFIG_ID   (WhatsApp ES configuration)
//   NEXT_PUBLIC_META_GRAPH_VERSION               (optional, defaults v22.0)

const GRAPH_VERSION = process.env.NEXT_PUBLIC_META_GRAPH_VERSION || "v22.0";
const APP_ID = process.env.NEXT_PUBLIC_META_APP_ID;
const WA_CONFIG_ID = process.env.NEXT_PUBLIC_META_EMBEDDED_SIGNUP_CONFIG_ID;

interface FbLoginResponse { authResponse?: { code?: string } | null; status?: string }
interface FbLoginOptions {
  config_id: string;
  response_type: "code";
  override_default_response_type: boolean;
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
    let session: { wabaId?: string; phoneNumberId?: string } = {};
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
        if (data?.type === "WA_EMBEDDED_SIGNUP" && data?.data) {
          session = { wabaId: data.data.waba_id, phoneNumberId: data.data.phone_number_id };
        }
      } catch { /* non-JSON message from the popup — ignore */ }
    };
    window.addEventListener("message", onMessage);
    window.FB!.login((response) => {
      window.removeEventListener("message", onMessage);
      const code = response?.authResponse?.code;
      if (!code) return reject(new Error("Sign-up was cancelled"));
      if (!session.wabaId || !session.phoneNumberId) {
        return reject(new Error("Meta did not return the WhatsApp account details — please complete the whole flow"));
      }
      resolve({ code, wabaId: session.wabaId, phoneNumberId: session.phoneNumberId });
    }, {
      config_id: WA_CONFIG_ID,
      response_type: "code",
      override_default_response_type: true,
      extras: signupExtras(variant),
    });
  });
}

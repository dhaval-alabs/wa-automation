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

// Why FB.login came back with no code. Meta's popup posts WA_EMBEDDED_SIGNUP
// messages as soon as the sign-up flow actually starts, so their ABSENCE means
// the popup never got that far — the dialog itself refused ("It looks like this
// app isn't available"), or the browser blocked the popup. Calling that
// "cancelled" sends people hunting in the portal when the fix is entirely in the
// Meta App Dashboard, so the three cases get three different messages.
export function signupFailureMessage(seen: string[], metaError?: string | null): string {
  if (metaError) return `Meta stopped the sign-up: ${metaError}`;
  if (seen.length) return "Sign-up was cancelled before it finished — nothing was connected.";
  return [
    `Meta closed the sign-up window without starting the flow.`,
    `If it said "this app isn't available", the block is in the Meta App Dashboard, not here — check, for app ${APP_ID || "(unset)"}:`,
    `(1) the app is Live, not in Development mode;`,
    `(2) the Facebook account you signed in with has a role on it (admin/developer/tester) — a Live app still hides itself from accounts with no role while any required permission is unapproved;`,
    `(3) Embedded Signup configuration ${WA_CONFIG_ID || "(unset)"} belongs to that same app and is still active;`,
    `(4) this site's domain is listed under Facebook Login for Business → Allowed Domains for the JavaScript SDK.`,
    `Full steps: docs/coexistence.md. If no window opened at all, your browser blocked the popup.`,
  ].join(" ");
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
    const seen: string[] = [];   // WA_EMBEDDED_SIGNUP events, for diagnosis on failure
    let metaError: string | null = null;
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
          // Meta's own words beat any guess we could make.
          if (data?.event === "ERROR") {
            const d = (data?.data ?? {}) as Record<string, unknown>;
            metaError = String(d.error_message || d.error_id || "Meta reported an error");
          }
          // Accumulate — waba_id and phone_number_id can arrive in separate messages.
          if (data?.data?.waba_id) session.wabaId = data.data.waba_id;
          if (data?.data?.phone_number_id) session.phoneNumberId = data.data.phone_number_id;
        }
      } catch { /* non-JSON message from the popup — ignore */ }
    };
    window.addEventListener("message", onMessage);
    window.FB!.login((response) => {
      const code = response?.authResponse?.code;
      if (!code) {
        window.removeEventListener("message", onMessage);
        return reject(new Error(signupFailureMessage(seen, metaError)));
      }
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

// Google Ads conversions: when a lead who came from a Google ad (we hold their
// gclid) reaches a stage the business cares about, record it as an offline
// conversion so Google's bidding learns which clicks become customers.
//
// Through Google's Data Manager API, not the Google Ads API's
// UploadClickConversions: Google's guide (read 2026-11-18) says new offline
// conversion implementations must use Data Manager, and the old path refuses
// projects that had not uploaded before mid-2026.
//
// Facts relied on (developers.google.com/data-manager):
//   - POST https://datamanager.googleapis.com/v1/events:ingest
//   - destinations[]: operatingAccount {accountType GOOGLE_ADS, accountId},
//     loginAccount (the account the credential's user reaches), and
//     productDestinationId = the conversion action's ID.
//   - events[]: eventTimestamp (RFC 3339), transactionId, eventSource,
//     adIdentifiers.gclid, conversionValue, currency, userData.userIdentifiers
//     (SHA-256, encoding HEX), consent.adUserData.
//   - OAuth scope https://www.googleapis.com/auth/datamanager (stated for the
//     sibling audience method; the business's refresh token must carry it).
// Not verified against live traffic; validateOnly exists for a first test.

import { createHash } from "node:crypto";
import { DeliveryError, failed, unreachable, type OutboundEvent, type OutboundProvider } from "../delivery";
import { parseStageMap } from "./metaconversions";

const TOKEN_URL = "https://oauth2.googleapis.com/token";
const INGEST_URL = "https://datamanager.googleapis.com/v1/events:ingest";
const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");
const digitsOnly = (s: string) => s.replace(/\D/g, "");

/** Google's normalisation: trimmed, lowercase; for gmail.com / googlemail.com the dots before the @ go. */
export function googleEmailHash(email: string | undefined): string | null {
  let e = (email ?? "").trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e)) return null;
  const [local, domain] = e.split("@");
  if (domain === "gmail.com" || domain === "googlemail.com") e = `${local.replace(/\./g, "")}@${domain}`;
  return sha256(e);
}
/** E.164 ("+919876500001") before hashing. */
export function googlePhoneHash(phone: string | undefined): string | null {
  const d = digitsOnly(phone ?? "").replace(/^0+/, "");
  return d.length >= 10 && d.length <= 15 ? sha256(`+${d}`) : null;
}

/** The stage map for Google: stage → conversion action ID (digits only). */
export function actionFor(config: Record<string, string>, stage: string | undefined): string | null {
  const id = parseStageMap(config.stageMap).get((stage ?? "").trim().toLowerCase());
  return id && /^\d{1,20}$/.test(id.trim()) ? id.trim() : null;
}

export type GoogleBuilt = { body: Record<string, unknown>; actionId: string } | { skip: string };

/** The events:ingest request for this lead, or why it is not sent. */
export function buildGoogleRequest(e: OutboundEvent, config: Record<string, string>, now = new Date()): GoogleBuilt {
  const gclid = e.ids?.gclid?.trim();
  if (!gclid) return { skip: "This lead did not come from a Google ad (no gclid on file), so there is nothing to credit." };
  if (e.key !== "lead.stage_changed") return { skip: "Only stage changes are sent to Google Ads." };
  const actionId = actionFor(config, e.stage);
  if (!actionId) return { skip: `The stage "${e.stage ?? ""}" is not in your stage map, so it is not sent to Google Ads.` };
  const customer = digitsOnly(config.customerId ?? "");
  const login = digitsOnly(config.loginCustomerId ?? "") || customer;
  const ids = [googleEmailHash(e.email), googlePhoneHash(e.phone)].filter(Boolean) as string[];
  const value = e.valueAmount ?? (Number(config.conversionValue) > 0 ? Number(config.conversionValue) : undefined);
  const consent = (config.adUserDataConsent ?? "").trim().toLowerCase();
  const event: Record<string, unknown> = {
    eventTimestamp: now.toISOString(),
    // Stable per lead and stage, and carries no phone number.
    transactionId: sha256(e.dedupeKey ?? `${e.phone}:${e.stage}`).slice(0, 32),
    eventSource: "OTHER",
    adIdentifiers: { gclid },
    ...(value ? { conversionValue: value, currency: (e.currency || config.currency || "INR").toUpperCase() } : {}),
    ...(ids.length ? { userData: { userIdentifiers: [
      ...(googleEmailHash(e.email) ? [{ emailAddress: googleEmailHash(e.email) }] : []),
      ...(googlePhoneHash(e.phone) ? [{ phoneNumber: googlePhoneHash(e.phone) }] : []),
    ] } } : {}),
  };
  return {
    actionId,
    body: {
      destinations: [{
        operatingAccount: { accountType: "GOOGLE_ADS", accountId: customer },
        loginAccount: { accountType: "GOOGLE_ADS", accountId: login },
        productDestinationId: actionId,
      }],
      encoding: "HEX",
      ...(consent === "granted" || consent === "denied" ? { consent: { adUserData: consent === "granted" ? "CONSENT_GRANTED" : "CONSENT_DENIED" } } : {}),
      events: [event],
      ...(config.validateOnly === "yes" ? { validateOnly: true } : {}),
    },
  };
}

async function accessToken(config: Record<string, string>, secrets: Record<string, string>): Promise<string> {
  const form = new URLSearchParams({
    client_id: (config.clientId ?? "").trim(), client_secret: (secrets.clientSecret ?? "").trim(),
    refresh_token: (secrets.refreshToken ?? "").trim(), grant_type: "refresh_token",
  });
  const res = await fetch(TOKEN_URL, { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: form, redirect: "error", signal: AbortSignal.timeout(10000) })
    .catch(err => unreachable("Google", err));
  const text = await res.text().catch(() => "");
  if (!res.ok) {
    if (res.status >= 500) failed("Google", res.status, "");
    throw new DeliveryError("Google did not accept the OAuth client or refresh token. Create a new refresh token with the Data Manager scope and paste it here.");
  }
  const t = (JSON.parse(text) as { access_token?: string }).access_token;
  if (!t) throw new DeliveryError("Google returned no access token. Check the OAuth client ID, secret and refresh token.");
  return t;
}

function refusal(status: number, body: string): string {
  let msg = "";
  try { msg = (JSON.parse(body) as { error?: { message?: string } }).error?.message ?? ""; } catch { /* not JSON */ }
  if (status === 401) return "Google rejected the access. Create a new refresh token and paste it here.";
  if (status === 403) return "This Google account cannot upload to that Google Ads account. Check the customer ID, the manager (login) account, and that the Data Manager API is enabled.";
  return `Google Ads answered HTTP ${status}${msg ? `: ${msg.slice(0, 200)}` : ""}.`;
}

export const googleAdsConversionsProvider: OutboundProvider = {
  async connect({ config, secrets }) {
    if (!/^\d{10}$/.test(digitsOnly(config.customerId ?? ""))) return { ok: false, detail: "The Google Ads customer ID is the 10-digit number at the top of Google Ads (dashes are fine)." };
    const login = digitsOnly(config.loginCustomerId ?? "");
    if (login && !/^\d{10}$/.test(login)) return { ok: false, detail: "The manager account ID is 10 digits too, or leave it empty." };
    if (!(config.clientId ?? "").trim() || !(secrets.clientSecret ?? "").trim() || !(secrets.refreshToken ?? "").trim()) {
      return { ok: false, detail: "Paste the OAuth client ID, client secret and refresh token." };
    }
    const bad = [...parseStageMap(config.stageMap).entries()].filter(([, v]) => !/^\d{1,20}$/.test(v.trim())).map(([k]) => k);
    if (bad.length) return { ok: false, detail: `In the stage map, each stage needs a conversion action ID (digits): ${bad.join(", ")}.` };
    try {
      await accessToken(config, secrets);
    } catch (err) {
      return { ok: false, detail: err instanceof Error ? err.message : String(err) };
    }
    return { ok: true, detail: "Connected to Google. Leads who came from a Google ad will be recorded as conversions when they reach a mapped stage." };
  },

  async send({ event, config, secrets }) {
    const built = buildGoogleRequest(event, config);
    if ("skip" in built) return { sent: false, detail: built.skip };
    const token = await accessToken(config, secrets);
    const res = await fetch(INGEST_URL, {
      method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify(built.body), redirect: "error", signal: AbortSignal.timeout(10000),
    }).catch(err => unreachable("Google Ads", err));
    const text = await res.text().catch(() => "");
    if (!res.ok) {
      if (res.status === 429 || res.status >= 500) failed("Google Ads", res.status, text);
      throw new DeliveryError(refusal(res.status, text));
    }
    return { sent: true, detail: `Recorded a conversion in Google Ads (action ${built.actionId}).${config.validateOnly === "yes" ? " Test mode: Google checked it but did not save it." : ""}` };
  },
};

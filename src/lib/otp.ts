// WhatsApp OTP service — the portal generates, delivers, and verifies login
// codes (replacing the old BSP's OTP API, which lost send rights when our app
// became the numbers' sole sender). Codes go out as Meta AUTHENTICATION
// templates from the configured number; only a salted hash is ever stored, and
// the plaintext code never appears in logs or API responses.

import { createHash, randomInt, timingSafeEqual } from "crypto";
import { db } from "./supabase";
import { getSetting, setSetting } from "./store";
import { credsFor } from "./channels";
import { sendAuthTemplate } from "./whatsapp";
import { callerTenantId } from "./tenantstore";
import { COMPANY_TENANT_ID } from "./tenant";

export const OTP_COOLDOWN_SECONDS = 45;   // min gap between sends to one phone
export const OTP_DAILY_CAP = 10;          // sends per phone per calendar day
export const OTP_MAX_ATTEMPTS = 5;        // wrong guesses before the code dies
export const OTP_EXPIRY_MINUTES = 10;     // matches the template's footer copy

// Settings keys (wa_settings) — configured from Settings → OTP service.
export const OTP_CHANNEL_KEY = "otp_channel";     // default channel id, "" = primary/env
export const OTP_ROUTES_KEY = "otp_routes";       // area → number map (multi-number)
export const OTP_TEMPLATE_KEY = "otp_template";   // template name
export const OTP_TEMPLATE_DEFAULT = "login_otp";
export const OTP_TEMPLATE_LANG = "en_US";

// Area → number routes. The website sends { area } and the OTP leaves from that
// area's number; an absent area uses the default (OTP_CHANNEL_KEY). Each area's
// number is a WhatsApp channel id — the auth template must exist on its WABA.
export interface OtpRoute { area: string; channelId: string }

export async function getOtpRoutes(): Promise<OtpRoute[]> {
  const raw = await getSetting<OtpRoute[]>(OTP_ROUTES_KEY, []);
  if (!Array.isArray(raw)) return [];
  return raw
    .filter(r => r && typeof r.area === "string" && r.area.trim() && typeof r.channelId === "string" && r.channelId)
    .map(r => ({ area: r.area.trim(), channelId: r.channelId }));
}

export async function setOtpRoutes(routes: OtpRoute[]): Promise<void> {
  const seen = new Set<string>();
  const clean = (routes ?? [])
    .filter(r => r && r.area?.trim() && r.channelId)
    .map(r => ({ area: r.area.trim(), channelId: r.channelId }))
    .filter(r => { const k = r.area.toLowerCase(); if (seen.has(k)) return false; seen.add(k); return true; });
  await setSetting(OTP_ROUTES_KEY, clean);
}

// 4-digit code with full 10^4 range (leading zeros allowed), crypto-random.
export function newOtpCode(): string {
  return String(randomInt(0, 10_000)).padStart(4, "0");
}

// The secret peppers the hash, so a leaked table alone can't be brute-forced
// offline against plain sha256(code) rainbow lookups.
export function hashOtp(phone: string, code: string, secret: string): string {
  return createHash("sha256").update(`${phone}:${code}:${secret}`).digest("hex");
}

// Constant-time equality over hex strings of possibly different lengths.
export function safeEqual(a: string, b: string): boolean {
  const ba = Buffer.from(a, "utf8");
  const bb = Buffer.from(b, "utf8");
  if (ba.length !== bb.length) return false;
  return timingSafeEqual(ba, bb);
}

export function otpSecret(): string {
  return process.env.OTP_API_SECRET ?? "";
}

/**
 * What peppers every code's hash. A platform setting, never a business's:
 * every business sends and verifies with its own OTP key (Settings → OTP),
 * so nothing here may depend on a value a business has to put on our server.
 *
 * The website secret when it is set, so codes already sent keep verifying;
 * otherwise a value derived from the server's own sign-in secret (never that
 * secret itself). Stable, or a code sent would never verify. "" only when the
 * server has neither, and then the OTP routes refuse.
 */
export function otpPepper(): string {
  const site = otpSecret();
  if (site) return site;
  const jwt = process.env.ADMIN_JWT_SECRET ?? "";
  return jwt ? createHash("sha256").update(`mindbird-otp-pepper:v1:${jwt}`).digest("hex") : "";
}

/** Plain words for a server that can't hash codes at all. Never an env name. */
export const OTP_NOT_READY = "One-time codes aren't set up on this server yet. Contact support.";

// Shared-secret check for the public endpoints. Fails closed when the env
// secret is unset.
export function otpAuthed(req: Request): boolean {
  const secret = otpSecret();
  if (!secret) return false;
  const given = req.headers.get("x-otp-secret") ?? "";
  return safeEqual(given, secret);
}

const digits = (p: string) => (p || "").replace(/\D/g, "");
const today = () => new Date().toISOString().slice(0, 10);

export interface IssueResult {
  success?: boolean;
  error?: string;
  status?: number;              // suggested HTTP status for the error
  retryAfterSeconds?: number;   // present on cooldown rejections
}

// Maps a Postgres/PostgREST "object missing" error to the apply-migration hint.
function isMissingObject(err: unknown): boolean {
  const code = (err as { code?: string })?.code;
  return code === "42P01" || code === "42883" || code === "PGRST202";  // table / function / not-in-cache
}

// ── Whose code is it? ───────────────────────────────────────────────────────
//
// wa_otp_codes is keyed (tenant_id, phone) since 0087, but the 0059 functions
// found the row by phone alone. On the company's unconfined client — and on
// everybody's with enforcement off — that matched EVERY business's row for the
// customer: business B's send overwrote the company's live code, and B's
// verify consumed it. 0131 adds overloads that take the business.
//
// The business is the one the work is for: the confined context's tenant, else
// the caller recorded for an API-key / widget / portal request (set even with
// enforcement off), else the company. "Else the company" covers the
// platform's own codes — signup's phone proof and sign-in recovery run with
// no session — which is where the column default has always filed them.
/** The business an OTP row belongs to, for the current unit of work. */
export function otpTenantId(): string {
  return callerTenantId() ?? COMPANY_TENANT_ID;
}

type RpcClient = { rpc: (fn: string, args: Record<string, unknown>) => PromiseLike<{ data: unknown; error: unknown }> };

/**
 * Call an OTP function for one business.
 *
 * Tries the 0131 signature (with p_tenant_id). If the database does not have
 * it yet — the code deployed before the migration — it calls the 0059
 * signature instead, which is exactly today's behaviour, and says so with
 * `legacy` so the caller consumes the row the old way too. Never a window in
 * which no code can be sent or checked.
 */
export async function otpRpc(
  client: RpcClient,
  fn: "otp_reserve_send" | "otp_claim_attempt",
  args: Record<string, unknown>,
  tenantId: string,
): Promise<{ data: unknown; error: unknown; legacy: boolean }> {
  const first = await client.rpc(fn, { p_tenant_id: tenantId, ...args });
  if (first.error && isMissingObject(first.error)) {
    const old = await client.rpc(fn, args);
    return { data: old.data, error: old.error, legacy: true };
  }
  return { data: first.data, error: first.error, legacy: false };
}

// Generate + store + send one OTP. `opts.area` routes to that area's number
// (multi-number); `opts.channelId` pins a number directly; neither → the default
// number. The cooldown + daily cap are enforced by the otp_reserve_send DB
// function under a row lock, so concurrent bursts can't bypass them. The
// plaintext code lives only in this stack frame.
export async function issueOtp(rawPhone: string, opts?: { area?: string; channelId?: string }): Promise<IssueResult> {
  const phone = digits(rawPhone);
  if (phone.length < 8 || phone.length > 15) return { error: "phone must be 8–15 digits", status: 400 };

  // Resolve the sending number BEFORE reserving, so a bad area doesn't burn a
  // send slot. An explicit channelId wins; else an area is looked up (unknown
  // area is a loud 400, never a silent send from the wrong/default number);
  // else the default number.
  let channelId = (opts?.channelId ?? "").trim();
  if (!channelId && opts?.area?.trim()) {
    const area = opts.area.trim().toLowerCase();
    const match = (await getOtpRoutes()).find(r => r.area.toLowerCase() === area);
    if (!match) return { error: `OTP area "${opts.area.trim()}" is not configured`, status: 400 };
    channelId = match.channelId;
  }
  if (!channelId) channelId = await getSetting<string>(OTP_CHANNEL_KEY, "");

  // Resolved BEFORE the reserve, like the area lookup above it.
  //
  // The first version of this guard sat 37 lines further down, after
  // otp_reserve_send — so every refusal still burned one of the ten daily
  // sends and armed the 45-second cooldown with a code that could never go
  // out. The comment at the top of this function already stated the rule
  // ("so a bad area doesn't burn a send slot"); the channel check simply
  // did not follow it.
  const channel = channelId ? await credsFor(channelId) : undefined;
  if (channelId && !channel) {
    console.error(JSON.stringify({ tag: "otp_channel_missing", channelId }));
    return {
      error: `The OTP number is misconfigured: setting "${OTP_CHANNEL_KEY}" points at channel ${channelId}, which no longer exists. Pick a connected number in Settings → OTP.`,
      status: 503,
    };
  }

  const now = new Date();
  const code = newOtpCode();
  // Reserve atomically BEFORE calling Meta, so a failing burst still honors the
  // cooldown and the row already carries the code we're about to send.
  let gate: { allowed?: boolean; retry_after?: number; reason?: string } | undefined;
  try {
    const { data, error } = await otpRpc(db(), "otp_reserve_send", {
      p_phone: phone,
      p_hash: hashOtp(phone, code, otpPepper()),
      p_expires: new Date(now.getTime() + OTP_EXPIRY_MINUTES * 60_000).toISOString(),
      p_cooldown_s: OTP_COOLDOWN_SECONDS,
      p_daily_cap: OTP_DAILY_CAP,
      p_now: now.toISOString(),
    }, otpTenantId());
    if (error) throw error;
    gate = Array.isArray(data) ? data[0] : data;
  } catch (err) {
    if (isMissingObject(err)) return { error: "OTP store not ready — apply migration 0059_wa_otp.sql", status: 503 };
    return { error: "OTP store unavailable", status: 503 };
  }

  if (!gate?.allowed) {
    if (gate?.reason === "cooldown") return { error: "resend too soon", status: 429, retryAfterSeconds: gate.retry_after };
    if (gate?.reason === "daily_cap") return { error: "daily OTP limit reached for this phone", status: 429 };
    return { error: "OTP not allowed right now", status: 429 };
  }

  const template = await getSetting<string>(OTP_TEMPLATE_KEY, OTP_TEMPLATE_DEFAULT);
  const r = await sendAuthTemplate(phone, template, OTP_TEMPLATE_LANG, code, channel);
  if (r.error) {
    console.warn(`[otp] send failed for …${phone.slice(-4)}: ${r.error}`);
    return { error: `send failed: ${r.error}`, status: 502 };
  }
  console.log(JSON.stringify({ tag: "otp_sent", phone: `…${phone.slice(-4)}`, id: r.id }));
  return { success: true };
}

export interface VerifyResult { valid: boolean; reason?: string }

// Check a submitted code. otp_claim_attempt atomically checks expiry + the
// attempt cap and increments attempts under a row lock BEFORE we compare, so
// concurrent verifies can't test more than OTP_MAX_ATTEMPTS guesses. The hash
// comparison stays here and is constant-time; only the hash leaves the DB.
// Single-use: a match blanks the hash.
export async function verifyOtp(rawPhone: string, code: string): Promise<VerifyResult> {
  const phone = digits(rawPhone);
  const submitted = (code || "").trim();
  if (!phone || !/^\d{4,8}$/.test(submitted)) return { valid: false, reason: "bad_input" };

  const tenant = otpTenantId();
  let claim: { ok?: boolean; out_hash?: string; reason?: string } | undefined;
  let legacy = false;
  try {
    const r = await otpRpc(db(), "otp_claim_attempt", {
      p_phone: phone, p_max: OTP_MAX_ATTEMPTS, p_now: new Date().toISOString(),
    }, tenant);
    if (r.error) throw r.error;
    legacy = r.legacy;
    claim = (Array.isArray(r.data) ? r.data[0] : r.data) as typeof claim;
  } catch { return { valid: false, reason: "store_unavailable" }; }

  if (!claim?.ok) return { valid: false, reason: claim?.reason ?? "no_active_code" };

  const match = safeEqual(hashOtp(phone, submitted, otpPepper()), claim.out_hash ?? "");
  if (!match) return { valid: false, reason: "incorrect" };
  // Consume the code (single-use). The attempt slot was already claimed. This
  // business's row only — by phone alone it blanked every business's code for
  // the customer. (Before 0131 the row was found by phone, so it is consumed
  // the same way.)
  const spend = db().from("wa_otp_codes").update({ code_hash: "" });
  await (legacy ? spend : spend.eq("tenant_id", tenant)).eq("phone", phone).then(undefined, () => undefined);
  return { valid: true };
}

// Settings-card status: is everything wired? (Secret, table, channel, template
// approval state, today's volume.) Read-only.
export async function otpStatus(): Promise<{
  secretSet: boolean; tableReady: boolean; channelId: string; template: string; sendsToday: number; routes: OtpRoute[];
}> {
  let tableReady = true, sendsToday = 0;
  try {
    // Emailed reset codes share the table (key "email:…", lib/passwordreset.ts);
    // this card counts WhatsApp codes only.
    // This business's codes only (0131 files each code under its business).
    const { data, error } = await db().from("wa_otp_codes").select("sends_today").eq("tenant_id", otpTenantId()).eq("sends_day", today()).not("phone", "like", "email:%");
    if (error) throw error;
    sendsToday = (data ?? []).reduce((n, r) => n + ((r.sends_today as number) ?? 0), 0);
  } catch { tableReady = false; }
  return {
    secretSet: !!otpPepper(),
    tableReady,
    channelId: await getSetting<string>(OTP_CHANNEL_KEY, ""),
    template: await getSetting<string>(OTP_TEMPLATE_KEY, OTP_TEMPLATE_DEFAULT),
    sendsToday,
    routes: await getOtpRoutes(),
  };
}

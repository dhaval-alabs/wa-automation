// Password reset by EMAILED CODE — for accounts with no WhatsApp recovery number.
//
// Recovery was WhatsApp-only (lib/recovery.ts). Someone who never gave the
// portal a recovery number had no way back in: "Forgot password" answered
// "a code is on its way" and sent nothing, because there was nowhere to send
// it. Every self-serve business owner was in that position (26 Nov 2026).
//
// A CODE, not a link: the sign-in screen's reset step is "enter the code,
// then your new password", and it stays one flow whichever way the code
// arrived (a link was tried first and rejected the same day).
//
// ── Only to a CONFIRMED address ─────────────────────────────────────────────
//
// wa_users.email is taken on trust at signup and confirmed later by link. A
// code sent to an address nobody has proved would hand the account to whoever
// owns that inbox — a typo at signup ("gmial.com") would let a stranger take
// the workspace over. So the code goes only to a confirmed address.
//
// ── Stored like every other code ────────────────────────────────────────────
//
// Reuses wa_otp_codes and its atomic RPCs (0059): hash only, single use, a
// cooldown and daily cap on sends, a cap on wrong guesses. The row key is
// "email:<address>", which can never collide with a phone row (digits only).
//
// ── Which business the rows belong to: the COMPANY ──────────────────────────
//
// Signing in is platform-level: wa_users.email is unique across the platform,
// the code is mailed by the platform, and the account may be anybody's. So
// these rows are filed under the company tenant (COMPANY_TENANT_ID) — named
// explicitly (0131), not left to whichever business's row a phone-only lookup
// happened to find. That is also where the column default always put them, so
// no existing row moves.
// The hash is peppered with this module's own derived key, so a reset code is
// never interchangeable with a WhatsApp login code.
//
// ── What it does NOT do: sign anyone in ─────────────────────────────────────
//
// Like the WhatsApp code, it only sets a new password. The second factor is
// still owed at sign-in, so control of a mailbox alone is not access.
import { randomInt } from "crypto";
import { serviceDb } from "./supabase";
import { deriveKey, PASSWORD_RESET_KEY_INFO } from "./keys";
import { sendMail, mailConfigured } from "./mail";
import { hashPassword } from "./team";
import { MIN_PASSWORD_LENGTH } from "./recovery";
import { hashOtp, safeEqual, otpRpc, OTP_COOLDOWN_SECONDS, OTP_DAILY_CAP, OTP_MAX_ATTEMPTS } from "./otp";
import { COMPANY_TENANT_ID } from "./tenant";

/** Reset codes are platform-level and live under the company (see above). */
const RESET_CODE_TENANT = COMPANY_TENANT_ID;

export const RESET_CODE_MINUTES = 10;
export const RESET_CODE_DIGITS = 6;

const norm = (e: string) => (e ?? "").trim().toLowerCase();
/** The wa_otp_codes key for an emailed reset code. Exported for the tests. */
export const emailCodeKey = (email: string) => `email:${norm(email)}`;
const pepper = () => deriveKey(PASSWORD_RESET_KEY_INFO).toString("hex");

interface Account {
  id: string; email: string; name: string | null; tenant_id: string | null;
  active: boolean | null; email_verified_at: string | null; token_version: number | null;
}

async function account(email: string): Promise<Account | null> {
  const { data, error } = await serviceDb().from("wa_users")
    .select("id,email,name,tenant_id,active,email_verified_at,token_version")
    .eq("email", norm(email)).maybeSingle();
  if (error) throw new Error(`reset lookup failed: ${error.message}`);
  return (data as Account | null) ?? null;
}

/** Active, and its address proved. Anything else gets no code. */
function eligible(a: Account | null): a is Account {
  return !!a && a.active !== false && !!a.email_verified_at;
}

/**
 * Email a reset code. Returns whether one was sent. Never throws and never
 * says why not — the caller answers the same thing either way.
 */
export async function sendResetEmailCode(email: string): Promise<boolean> {
  try {
    if (!mailConfigured()) return false;
    const a = await account(email);
    if (!eligible(a)) return false;

    const key = emailCodeKey(a.email);
    const code = String(randomInt(0, 10 ** RESET_CODE_DIGITS)).padStart(RESET_CODE_DIGITS, "0");
    const now = new Date();
    // Reserved BEFORE sending, so the cooldown and daily cap hold even when
    // sends fail, and the row already carries the code being sent.
    const { data, error } = await otpRpc(serviceDb(), "otp_reserve_send", {
      p_phone: key,
      p_hash: hashOtp(key, code, pepper()),
      p_expires: new Date(now.getTime() + RESET_CODE_MINUTES * 60_000).toISOString(),
      p_cooldown_s: OTP_COOLDOWN_SECONDS,
      p_daily_cap: OTP_DAILY_CAP,
      p_now: now.toISOString(),
    }, RESET_CODE_TENANT);
    if (error) throw new Error((error as { message?: string }).message ?? "OTP store error");
    const gate = (Array.isArray(data) ? data[0] : data) as { allowed?: boolean } | undefined;
    if (!gate?.allowed) return false;

    const who = (a.name ?? "").trim().split(/\s+/)[0] || "there";
    const res = await sendMail({
      kind: "password_reset",
      tenantId: a.tenant_id,
      to: a.email,
      subject: `${code} is your password reset code`,
      text: [
        `Hi ${who},`,
        "",
        "Someone asked to reset the password for this email address. Your code is:",
        "",
        `    ${code}`,
        "",
        `Type it on the sign-in page with your new password. It works once, for ${RESET_CODE_MINUTES} minutes.`,
        "",
        "If this wasn't you, ignore this email. Your password stays as it is.",
      ].join("\n"),
    });
    return res.ok;
  } catch (e) {
    console.error("[passwordreset] send failed:", e instanceof Error ? e.message : e);
    return false;
  }
}

export type EmailResetOutcome = "ok" | "weak-password" | "bad-code";

/**
 * Spend the emailed code and set the new password. "bad-code" covers a wrong,
 * expired, used or too-often-guessed code and an account that cannot be reset
 * alike — telling them apart would only help someone guessing.
 */
export async function resetWithEmailCode(email: string, code: string, newPassword: string): Promise<{ outcome: EmailResetOutcome; email?: string }> {
  if ((newPassword ?? "").trim().length < MIN_PASSWORD_LENGTH) return { outcome: "weak-password" };
  const submitted = (code ?? "").trim();
  if (!/^\d{4,8}$/.test(submitted)) return { outcome: "bad-code" };

  const a = await account(email);
  if (!eligible(a)) return { outcome: "bad-code" };
  const key = emailCodeKey(a.email);

  // Claims one of the allowed attempts first (atomically), then compares.
  const { data, error, legacy } = await otpRpc(serviceDb(), "otp_claim_attempt", {
    p_phone: key, p_max: OTP_MAX_ATTEMPTS, p_now: new Date().toISOString(),
  }, RESET_CODE_TENANT);
  if (error) throw new Error((error as { message?: string }).message ?? "OTP store error");
  const claim = (Array.isArray(data) ? data[0] : data) as { ok?: boolean; out_hash?: string } | undefined;
  if (!claim?.ok || !safeEqual(hashOtp(key, submitted, pepper()), claim.out_hash ?? "")) return { outcome: "bad-code" };

  // Single use: spent before the password is written.
  const spend = serviceDb().from("wa_otp_codes").update({ code_hash: "" });
  await (legacy ? spend : spend.eq("tenant_id", RESET_CODE_TENANT)).eq("phone", key);

  const { error: upErr } = await serviceDb().from("wa_users").update({
    password_hash: hashPassword(newPassword.trim()),
    token_version: (a.token_version ?? 0) + 1,
  }).eq("id", a.id);
  if (upErr) throw new Error(upErr.message);
  return { outcome: "ok", email: a.email };
}

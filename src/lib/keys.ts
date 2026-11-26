// Purpose-separated keys derived from ADMIN_JWT_SECRET.
//
// The session JWT already uses ADMIN_JWT_SECRET directly. Anything else that
// needs a key derives one here instead of reusing that value, so two different
// subsystems can never verify each other's tokens: a half-authenticated 2FA
// ticket must not be accepted as a full session cookie, and that is guaranteed
// by the keys being different rather than by remembering to check a claim.

import { hkdfSync } from "crypto";

export function deriveKey(info: string, length = 32): Buffer {
  const s = process.env.ADMIN_JWT_SECRET;
  if (!s || s.length < 32) throw new Error("ADMIN_JWT_SECRET missing or too short (need ≥32 chars)");
  return Buffer.from(hkdfSync("sha256", Buffer.from(s, "utf8"), Buffer.alloc(0), Buffer.from(info, "utf8"), length));
}

export const TICKET_KEY_INFO = "alabs-connect/2fa-pending-ticket/v1";
export const TOTP_ENC_KEY_INFO = "alabs-connect/2fa-secret-encryption/v1";
// Per-tenant integration credentials (0090). Its own label so that this
// subsystem's key cannot decrypt a 2FA secret or verify a session ticket,
// and so a compromise of one does not extend to the others.
export const TENANT_SECRET_KEY_INFO = "mindbird/tenant-secret-encryption/v1";
// Owner impersonation (view-as-tenant). Its own label so an impersonation
// cookie cannot verify as a session, as a 2FA ticket, or decrypt a secret —
// the separation is what makes a stolen impersonation cookie useless rather
// than merely short-lived.
export const IMPERSONATION_KEY_INFO = "mindbird/owner-impersonation/v1";
// Email verification links (0095). Its own label so a verification link — which
// travels through mail servers, browser history and link scanners, and is the
// least protected token this system issues — can never be presented as a
// session, a 2FA ticket or an impersonation cookie.
export const EMAIL_VERIFY_KEY_INFO = "mindbird/email-verification/v1";
/** Emailed password reset codes (lib/passwordreset.ts) — their own pepper, never interchangeable with a WhatsApp code. */
export const PASSWORD_RESET_KEY_INFO = "mindbird/password-reset/v1";

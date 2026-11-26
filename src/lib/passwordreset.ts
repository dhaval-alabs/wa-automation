// Password reset by EMAIL LINK — for accounts with no WhatsApp recovery number.
//
// Recovery was WhatsApp-only (lib/recovery.ts). Someone who never gave the
// portal a recovery number had no way back in: "Forgot password" answered
// "a code is on its way" and sent nothing, because there was nowhere to send
// it. Every self-serve business owner was in that position (26 Nov 2026).
//
// ── Only to a CONFIRMED address ─────────────────────────────────────────────
//
// wa_users.email is taken on trust at signup and confirmed later by link. A
// reset link to an address nobody has proved would hand the account to
// whoever owns that inbox — a typo at signup ("gmial.com") would make a
// stranger able to take the workspace over. So the link goes only to an
// address that has itself been confirmed by clicking a link we sent to it.
//
// ── A signed link, no table ─────────────────────────────────────────────────
//
// Same shape as lib/emailverify.ts, with its OWN derived key, so a reset link
// can never be presented as a verification link or a session or vice versa.
// It carries the account's token_version, and setting the password bumps it:
// the link is therefore single-use, and any other password change (a second
// reset, an admin setting it) kills every link already sent.
//
// ── What it does NOT do: sign anyone in ─────────────────────────────────────
//
// Like the WhatsApp code, it only sets a new password. The second factor is
// still owed at sign-in, so control of a mailbox alone is not access.
import { SignJWT, jwtVerify } from "jose";
import { serviceDb } from "./supabase";
import { deriveKey, PASSWORD_RESET_KEY_INFO } from "./keys";
import { sendMail, mailConfigured } from "./mail";
import { siteUrl, usableOrigin } from "./links";
import { hashPassword } from "./team";
import { MIN_PASSWORD_LENGTH } from "./recovery";

export const RESET_LINK_MINUTES = 30;
const USE = "pw-reset";

const key = () => new Uint8Array(deriveKey(PASSWORD_RESET_KEY_INFO));
const norm = (e: string) => (e ?? "").trim().toLowerCase();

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

/** Active, and its address proved. Anything else gets no link. */
function eligible(a: Account | null): a is Account {
  return !!a && a.active !== false && !!a.email_verified_at;
}

export async function createResetToken(email: string, tokenVersion: number): Promise<string> {
  return new SignJWT({ sub: norm(email), tv: tokenVersion, use: USE })
    .setProtectedHeader({ alg: "HS256" })
    .setIssuedAt()
    .setExpirationTime(`${RESET_LINK_MINUTES}m`)
    .sign(key());
}

/** The link, or null when this deployment does not know its own public address
 *  (see emailverify.verifyUrl: a link read in a mail client must be absolute). */
export function resetUrl(token: string): string | null {
  const base = siteUrl();
  if (!usableOrigin(base)) return null;
  return `${base}/login?reset=${encodeURIComponent(token)}`;
}

/**
 * Email a reset link. Returns whether one was sent. Never throws and never
 * says why not — the caller answers the same thing either way.
 */
export async function sendResetEmail(email: string): Promise<boolean> {
  try {
    if (!mailConfigured()) return false;
    const a = await account(email);
    if (!eligible(a)) return false;
    const link = resetUrl(await createResetToken(a.email, a.token_version ?? 0));
    if (!link) {
      console.error(`[passwordreset] NOT sending a reset link: NEXT_PUBLIC_SITE_URL is "${siteUrl()}", which cannot be clicked from a mail client.`);
      return false;
    }
    const who = (a.name ?? "").trim().split(/\s+/)[0] || "there";
    const res = await sendMail({
      kind: "password_reset",
      tenantId: a.tenant_id,
      to: a.email,
      subject: "Reset your password",
      text: [
        `Hi ${who},`,
        "",
        "Someone asked to reset the password for this email address. To choose a new one, open this link:",
        link,
        "",
        `The link works once, for ${RESET_LINK_MINUTES} minutes.`,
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

export type LinkResetOutcome = "ok" | "weak-password" | "invalid";

/**
 * Spend the link and set the new password. "invalid" covers expired, tampered,
 * already used, deactivated and unconfirmed alike — telling them apart would
 * only help someone holding a link that is not theirs.
 */
export async function resetWithLink(token: string, newPassword: string): Promise<{ outcome: LinkResetOutcome; email?: string }> {
  if ((newPassword ?? "").trim().length < MIN_PASSWORD_LENGTH) return { outcome: "weak-password" };

  let sub: string, tv: number;
  try {
    const { payload } = await jwtVerify(token ?? "", key());
    if (payload.use !== USE || typeof payload.sub !== "string" || typeof payload.tv !== "number") return { outcome: "invalid" };
    sub = payload.sub; tv = payload.tv;
  } catch {
    return { outcome: "invalid" };
  }

  const a = await account(sub);
  if (!eligible(a) || (a.token_version ?? 0) !== tv) return { outcome: "invalid" };

  // Conditional on the version the link was issued for, so two tabs racing the
  // same link cannot both win: the second finds the version already moved.
  let q = serviceDb().from("wa_users").update({
    password_hash: hashPassword(newPassword.trim()),
    token_version: tv + 1,
  }).eq("id", a.id);
  q = a.token_version == null ? q.is("token_version", null) : q.eq("token_version", tv);
  const { data, error } = await q.select("id");
  if (error) throw new Error(error.message);
  if (!((data as unknown[]) ?? []).length) return { outcome: "invalid" };
  return { outcome: "ok", email: a.email };
}

// Proving that an email address belongs to whoever typed it.
//
// wa_users.email is the global login identity. Signup proves the WhatsApp
// number and takes the address on trust, so with public signup open anyone can
// permanently claim any address on the platform and its real owner can never
// use the product.
//
// ── A signed link, not a row ────────────────────────────────────────────────
//
// The token carries its own meaning: the address, and an expiry. Nothing needs
// storing, so there is no table to clean up and no state to get out of step
// with the flag it sets.
//
// Single use is not enforced, and does not need to be. Redeeming the link sets
// email_verified_at; redeeming it a second time sets it to the same value for
// the same address. There is no other effect to replay.
//
// It has its OWN derived key. A verification link is the least protected token
// this system issues — it goes through mail servers, sits in browser history
// and is followed by link scanners before the person ever clicks — so the one
// thing that must be true is that it cannot be presented anywhere else. A
// separate key makes that structural rather than a check somebody remembers.

import { SignJWT, jwtVerify } from "jose";
import { serviceDb } from "./supabase";
import { deriveKey, EMAIL_VERIFY_KEY_INFO } from "./keys";
import { sendMail, mailConfigured } from "./mail";
import { siteUrl, usableOrigin } from "./links";

// Long enough to survive a weekend and a spam folder. Short enough that a link
// leaked from an old mailbox is not a permanent key to the account.
const TTL = "48h";

const key = () => new Uint8Array(deriveKey(EMAIL_VERIFY_KEY_INFO));
const norm = (e: string) => (e ?? "").trim().toLowerCase();

export async function createVerifyToken(email: string): Promise<string> {
  return new SignJWT({ sub: norm(email) })
    .setProtectedHeader({ alg: "HS256" })
    .setIssuedAt()
    .setExpirationTime(TTL)
    .sign(key());
}

/** The address this token proves, or null if it proves nothing. */
export async function emailFromToken(token: string | undefined): Promise<string | null> {
  if (!token) return null;
  try {
    const { payload } = await jwtVerify(token, key());
    return typeof payload.sub === "string" && payload.sub ? payload.sub : null;
  } catch {
    // Expired, tampered with, or signed for another purpose. All the same
    // answer: it proves nothing.
    return null;
  }
}

/**
 * The clickable link, or null when this deployment does not know its own
 * address.
 *
 * Nullable rather than best-effort, and that is the whole point. This is the
 * one URL in the product that is read in a MAIL CLIENT, on a device that has
 * never visited the site — so unlike every other link, a relative path or a
 * stale placeholder is not a degraded version of the feature, it is a dead
 * link, and the person who follows it cannot get back to the right one.
 *
 * NEXT_PUBLIC_SITE_URL defaults to localhost and is routinely left at a
 * copied-from-.env.example placeholder; usableOrigin() already exists because
 * the same variable, baked into a Meta-approved template, cannot be corrected
 * afterwards. Same variable, same hazard, so the same check rather than a
 * second opinion about what counts as a real domain.
 */
export function verifyUrl(token: string): string | null {
  const base = siteUrl();
  if (!usableOrigin(base)) return null;
  return `${base}/api/signup/verify?token=${encodeURIComponent(token)}`;
}

/**
 * Record that the address was proved.
 *
 * serviceDb: this runs from a link click with no session and no tenant
 * context, so there is nothing to confine it to — and wa_users is keyed on a
 * global email by design.
 *
 * Only ever sets the column when it is null, so following an old link cannot
 * move an existing timestamp and rewrite when the proof happened.
 */
export async function markVerified(email: string): Promise<boolean> {
  const { data, error } = await serviceDb()
    .from("wa_users")
    .update({ email_verified_at: new Date().toISOString() })
    .eq("email", norm(email))
    .is("email_verified_at", null)
    .select("id");
  if (error) throw new Error(error.message);
  return ((data as unknown[]) ?? []).length > 0;
}

/** Has this address been proved? */
export async function isVerified(email: string): Promise<boolean> {
  const { data } = await serviceDb()
    .from("wa_users").select("email_verified_at").eq("email", norm(email)).maybeSingle();
  return !!(data as { email_verified_at?: string | null } | null)?.email_verified_at;
}

/**
 * Send the link. Returns false when mail is not configured or the send failed.
 *
 * Never throws: this is called at the end of a signup that has already created
 * a business, and an email failure must not undo it. The caller reports "we
 * could not send the email" rather than "signup failed".
 */
/**
 * `tenantId` is the business this address belongs to.
 *
 * Optional only so an unattributed send still goes out — a confirmation is
 * worth sending even when we cannot file it. But a signup always knows:
 * 16 Oct, one verify email sat in wa_email_log owned by nobody because this
 * was called with the address and the name and nothing else, while the
 * user's own tenant was right there at the call site. With two businesses
 * live, an unowned row is read as the company's, which is how one business
 * comes to see another's data.
 */
export async function sendVerification(email: string, name: string, tenantId?: string | null): Promise<boolean> {
  if (!mailConfigured()) return false;

  // Refuse rather than send a confirmation whose link goes nowhere. An email
  // that arrives and cannot be acted on is worse than none: it burns the one
  // 48-hour token, it teaches a brand-new customer that the product is broken,
  // and the provider still reports it as delivered — so the failure is
  // invisible on both sides. Loud, because nothing else will say it.
  const link = verifyUrl(await createVerifyToken(email));
  if (!link) {
    console.error(
      `[emailverify] NOT sending a confirmation to ${email}: NEXT_PUBLIC_SITE_URL is ` +
      `"${siteUrl()}", which cannot be clicked from a mail client. Set it to the live domain.`,
    );
    return false;
  }
  const who = (name ?? "").trim().split(/\s+/)[0] || "there";
  const res = await sendMail({
    kind: "verify",
    tenantId: tenantId ?? null,
    to: email,
    subject: "Confirm your email address",
    text: [
      `Hi ${who},`,
      "",
      "Please confirm this address so it can be used to sign in:",
      link,
      "",
      "The link works for 48 hours.",
      "",
      "If you did not create a Mindbird account, you can ignore this — the address will not be used.",
    ].join("\n"),
  });
  return res.ok;
}

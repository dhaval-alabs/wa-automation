// Password recovery by WhatsApp OTP.
//
// Reuses lib/otp.ts wholesale — it already has an atomic reserve (cooldown +
// daily cap under a row lock), an attempt cap, constant-time comparison and
// single-use codes. Re-implementing any of that here would be strictly worse.
//
// The code is sent through the "PPC" OTP route, i.e. the PPC SM number. That
// route is read from settings rather than hardcoded, so re-pointing the PPC
// area moves password recovery with it — and the default otp_channel is
// deliberately NOT used, because it currently points at a channel that no
// longer exists.
//
// WHAT THIS DELIBERATELY DOES NOT DO: hand out a session. A verified code lets
// someone set a new password; the second factor is still owed at sign-in. If
// this signed people in, control of a WhatsApp number would equal full access
// to the portal — and a WhatsApp number is precisely what was taken from this
// business on 14 Sep.

import { SignJWT, jwtVerify } from "jose";
import { db, serviceDb } from "./supabase";
import { deriveKey } from "./keys";
import { hashPassword } from "./team";
// Codes come from the platform's own number (accountcodes.ts): the AnalytixLabs
// "PPC" area this used to look up exists only in AnalytixLabs' settings.
import { sendAccountCode, checkAccountCode } from "./accountcodes";
export const MIN_PASSWORD_LENGTH = 10;

const TABLE_MISSING = new Set(["42P01", "PGRST205", "PGRST106"]);
const key = (email: string) => email.trim().toLowerCase();
export const digitsOnly = (s: string) => (s ?? "").replace(/\D/g, "");

export interface RecoveryState {
  available: boolean;
  phone: string | null;      // masked for display, never the full number
  verified: boolean;
  /** Set by an admin, so it can already receive a reset code. */
  adminSet: boolean;
}

interface Row { email: string; phone: string; verified_at: string | null; set_by?: string }

/**
 * Can this row receive a reset code?
 *
 * Verified means the handset answered a code. Admin-set means a trusted admin
 * put the number there from an authenticated session — and since an admin can
 * already set a member's password outright, a code going there grants nothing
 * they did not already have. A SELF-claimed unverified number is neither, and
 * stays inert: it is the one a stolen session could have planted.
 */
function usableForReset(row: Row | null | undefined): row is Row {
  return !!row && (!!row.verified_at || row.set_by === "admin");
}

// Shows enough to recognise your own number, not enough to be a phone number.
export function maskPhone(phone: string): string {
  const d = digitsOnly(phone);
  return d.length < 4 ? "••••" : `••••••${d.slice(-4)}`;
}

async function readRow(email: string): Promise<{ row: Row | null; available: boolean }> {
  const { data, error } = await serviceDb().from("wa_user_recovery").select("*").eq("email", key(email)).maybeSingle();
  if (error) {
    if (TABLE_MISSING.has(error.code)) return { row: null, available: false };
    throw new Error(`recovery lookup failed: ${error.message}`);
  }
  return { row: (data as Row | null) ?? null, available: true };
}

async function readByPhone(rawPhone: string): Promise<Row | null> {
  const phone = digitsOnly(rawPhone);
  if (phone.length < 10) return null;
  // Only rows that could actually receive a code are candidates — a self-claimed
  // unverified number must not be able to identify an account, or a number
  // nobody has proved could decide whose password gets reset.
  const { data, error } = await serviceDb().from("wa_user_recovery").select("*");
  if (error) {
    if (TABLE_MISSING.has(error.code)) return null;
    throw new Error(`recovery lookup failed: ${error.message}`);
  }
  const usable = ((data ?? []) as Row[]).filter(usableForReset);

  const exact = usable.filter(r => digitsOnly(r.phone) === phone);
  if (exact.length === 1) return exact[0];
  if (exact.length > 1) return null;

  // Country-code mismatch. A number can be stored as 8368872108 and typed as
  // 918368872108 (or the reverse), and an exact comparison then finds nothing
  // while the person is looking at the right handset. Compared on the last ten
  // digits instead — and still refused if that matches more than one account,
  // so the looser match cannot pick somebody at random.
  const tail = phone.slice(-10);
  const near = usable.filter(r => digitsOnly(r.phone).slice(-10) === tail);
  return near.length === 1 ? near[0] : null;
}

/**
 * Turn whatever was typed on the reset screen — an email or a WhatsApp number —
 * into the one account it identifies, or null.
 *
 * The answer never leaves the server. Returning it to the caller would make
 * this screen a way to ask "whose account is this number?", which is worth more
 * to an attacker than the reset itself: it maps staff to personal phone numbers.
 */
export async function resolveAccount(identifier: string): Promise<string | null> {
  const id = (identifier ?? "").trim();
  if (!id) return null;
  if (id.includes("@")) {
    const { row } = await readRow(id).catch(() => ({ row: null }));
    return usableForReset(row) ? row.email : null;
  }
  const row = await readByPhone(id).catch(() => null);
  return row?.email ?? null;
}

/** Masked recovery numbers for every account — admin view, so a human can check
 *  which number is registered against whom without reading it out of the DB. */
export async function recoveryDirectory(): Promise<Map<string, { phone: string; verified: boolean; usable: boolean }>> {
  try {
    const { data, error } = await serviceDb().from("wa_user_recovery").select("email, phone, verified_at, set_by");
    if (error) throw error;
    return new Map((data ?? []).map((r: Row) => [r.email, {
      phone: maskPhone(r.phone),
      verified: !!r.verified_at,
      // Whether a forgotten password can actually be reset to it today — the
      // question an admin is really asking when they look at this list.
      usable: usableForReset(r),
    }]));
  } catch {
    return new Map();
  }
}

export async function recoveryState(email: string): Promise<RecoveryState> {
  const { row, available } = await readRow(email);
  return {
    available,
    phone: row ? maskPhone(row.phone) : null,
    verified: !!row?.verified_at,
    adminSet: row?.set_by === "admin",
  };
}

export interface StartResult { ok: boolean; error?: string; status?: number }

/**
 * Claim a number and send it a code.
 *
 * SET ONCE. A verified number cannot be replaced by the person who owns the
 * account — only an admin can clear it. Otherwise a stolen session would be
 * enough to swap the recovery number to the attacker's own handset and keep the
 * account permanently: they already have access at that point, and this would
 * hand them a way back in after the password is changed.
 *
 * An unverified claim can still be corrected, because it grants nothing — it is
 * inert until a code comes back — and refusing would strand anyone who mistyped
 * a digit with no way forward.
 */
export async function startVerification(email: string, rawPhone: string): Promise<StartResult> {
  const { row, available } = await readRow(email);
  if (!available) return { ok: false, error: "Recovery is not set up on this deployment — apply migration 0081_recovery_phone.sql", status: 503 };
  if (row?.verified_at) {
    return { ok: false, error: "A recovery number is already set for this account. Ask an admin to clear it first.", status: 409 };
  }

  // A number an admin entered when creating the account is the one that gets
  // the code — the supplied value is ignored rather than trusted, so the person
  // signing in cannot quietly point recovery somewhere else. A number you
  // entered yourself and never confirmed can be corrected: until 9 Dec the
  // typed value was ignored for those too, so a mistyped digit was permanent.
  const typed = digitsOnly(rawPhone);
  const correcting = !!row && row.set_by !== "admin" && typed.length > 0 && typed !== digitsOnly(row.phone);
  const phone = row && !correcting ? row.phone : typed;
  if (phone.length < 10 || phone.length > 15) return { ok: false, error: "Enter the number with its country code, e.g. 919876543210", status: 400 };
  // Checked again on confirm; asked now so nobody types a code that can never count.
  if (await verifiedElsewhere(email, phone)) return { ok: false, error: ALREADY_ELSEWHERE, status: 409 };

  if (!row || correcting) {
    // Written unverified FIRST, so the row the code will be checked against
    // already exists and a delivered code can never be orphaned.
    const { error } = await serviceDb().from("wa_user_recovery").upsert({
      email: key(email), phone, verified_at: null, set_by: "self", updated_at: new Date().toISOString(),
    }, { onConflict: "email" });
    if (error) return { ok: false, error: error.message, status: 500 };
  }

  const sent = await sendAccountCode(phone);
  if (sent.error) return { ok: false, error: sent.error, status: sent.status ?? 502 };
  return { ok: true };
}

/**
 * Record the number an admin entered while creating the account, unverified.
 * No code is sent: the person is not there yet. They prove it the first time
 * they sign in, and because the row already exists they can only confirm THIS
 * number rather than substituting another.
 */
export async function claimForAccount(email: string, rawPhone: string): Promise<void> {
  const phone = digitsOnly(rawPhone);
  if (phone.length < 10 || phone.length > 15) throw new Error("Enter the WhatsApp number with its country code, e.g. 919876543210");
  const { row, available } = await readRow(email);
  if (!available) throw new Error("Recovery is not set up yet — apply migration 0081_recovery_phone.sql");
  // Never silently overwrite a number that has already been proved.
  if (row?.verified_at) return;
  const { error } = await serviceDb().from("wa_user_recovery").upsert({
    email: key(email), phone, verified_at: null, set_by: "admin", updated_at: new Date().toISOString(),
  }, { onConflict: "email" });
  if (error) throw new Error(error.message);
}

const ALREADY_ELSEWHERE = "That number is already the recovery number for another account. Use a different number, or ask an admin to clear it from the other account first.";

/** Is this handset (compared on its last ten digits) already a verified recovery number of another account? */
async function verifiedElsewhere(email: string, phone: string): Promise<boolean> {
  const tail = digitsOnly(phone).slice(-10);
  const others = await serviceDb().from("wa_user_recovery").select("email, phone").not("verified_at", "is", null);
  return ((others.data ?? []) as Row[]).some(r => r.email !== key(email) && digitsOnly(r.phone).slice(-10) === tail);
}

export async function confirmVerification(email: string, code: string): Promise<boolean> {
  const { row } = await readRow(email);
  if (!row || row.verified_at) return false;
  const v = await checkAccountCode(row.phone, code);
  if (!v.valid) return false;

  // The unique index compares strings, so 8368872108 and 918368872108 are two
  // different rows to the database and the same handset to everyone else.
  // Letting both verify would put one phone in charge of two accounts, and
  // resolveAccount would then have to guess which. Refused here, where there is
  // still a person to tell.
  if (await verifiedElsewhere(email, row.phone)) throw new Error(ALREADY_ELSEWHERE);

  const { error } = await serviceDb().from("wa_user_recovery")
    .update({ verified_at: new Date().toISOString(), updated_at: new Date().toISOString() })
    .eq("email", key(email));
  if (error) throw new Error(error.message);
  return true;
}

// ── Changing a confirmed number ──────────────────────────────────────────────
//
// The confirmed number stays in charge until the NEW handset answers a code,
// so a half-finished change never leaves the account with no way back in.
// The new number travels in a short signed ticket bound to this account rather
// than in the table, so nothing about the confirmed row changes until the end.
// The route asks for the password before any of this (reauth.ts).

const CHANGE_TTL = "15m";
const changeKey = () => new Uint8Array(deriveKey("mindbird recovery number change v1"));

export interface ChangeStart extends StartResult { ticket?: string }

/** Send a code to the new number. The confirmed one is untouched. */
export async function startNumberChange(email: string, rawPhone: string): Promise<ChangeStart> {
  const { row, available } = await readRow(email);
  if (!available) return { ok: false, error: "Recovery is not set up on this deployment — apply migration 0081_recovery_phone.sql", status: 503 };
  if (!row?.verified_at) return { ok: false, error: "There is no confirmed number to change yet. Add one with Send code.", status: 409 };
  const phone = digitsOnly(rawPhone);
  if (phone.length < 10 || phone.length > 15) return { ok: false, error: "Enter the number with its country code, e.g. 919876543210", status: 400 };
  if (phone.slice(-10) === digitsOnly(row.phone).slice(-10)) return { ok: false, error: "That is already your recovery number.", status: 400 };
  if (await verifiedElsewhere(email, phone)) return { ok: false, error: ALREADY_ELSEWHERE, status: 409 };

  const sent = await sendAccountCode(phone);
  if (sent.error) return { ok: false, error: sent.error, status: sent.status ?? 502 };
  const ticket = await new SignJWT({ sub: key(email), ph: phone })
    .setProtectedHeader({ alg: "HS256" }).setIssuedAt().setExpirationTime(CHANGE_TTL).sign(changeKey());
  return { ok: true, ticket };
}

/** The new handset answered: it becomes the confirmed number. */
export async function confirmNumberChange(email: string, ticket: string, code: string): Promise<boolean> {
  let phone: string;
  try {
    const { payload } = await jwtVerify(ticket, changeKey());
    if (payload.sub !== key(email) || typeof payload.ph !== "string") return false;
    phone = payload.ph;
  } catch {
    return false;
  }
  const { row } = await readRow(email);
  if (!row?.verified_at) return false;
  const v = await checkAccountCode(phone, code);
  if (!v.valid) return false;
  if (await verifiedElsewhere(email, phone)) throw new Error(ALREADY_ELSEWHERE);

  const now = new Date().toISOString();
  const { error } = await serviceDb().from("wa_user_recovery")
    .update({ phone, verified_at: now, set_by: "self", updated_at: now })
    .eq("email", key(email));
  if (error) throw new Error(error.message);
  return true;
}

export async function forgetRecovery(email: string): Promise<void> {
  const { error } = await serviceDb().from("wa_user_recovery").delete().eq("email", key(email));
  if (error) throw new Error(error.message);
}

/**
 * Send a reset code, if and only if this account has a VERIFIED number.
 *
 * Returns nothing the caller can branch on, on purpose. Every outcome — no
 * such account, no number on file, an unverified number, a code genuinely
 * sent — has to look identical from outside, or this endpoint becomes a way to
 * discover who has an account here and who has recovery set up.
 */
/**
 * "whatsapp" when the account has a usable recovery number (the code went, or
 * was refused by the OTP cooldown/cap — either way WhatsApp is ITS channel);
 * "none" when there is no number to send to. The forgot route then tries the
 * emailed link (lib/passwordreset.ts) for "none".
 */
export async function sendResetCode(identifier: string): Promise<"whatsapp" | "none"> {
  const email = await resolveAccount(identifier).catch(() => null);
  if (!email) return "none";
  const { row, available } = await readRow(email).catch(() => ({ row: null, available: false }));
  if (!available || !usableForReset(row)) return "none";
  // Only send a code that can actually lead somewhere. What decides that is
  // whether there is a wa_users row to write a new password INTO — not whether
  // the address happens to match ADMIN_USER. The owner address very often also
  // has a member row (it does here), and that row is perfectly resettable;
  // refusing on the address alone silently did nothing for the one person most
  // likely to be trying it.
  if (!(await hasResettableAccount(email))) return "none";
  await sendAccountCode(row.phone).catch(() => undefined);
  return "whatsapp";
}

/**
 * Signup proves the owner's WhatsApp number with a code before the account
 * exists — and then threw that proof away, so every self-serve owner had no
 * recovery number and "Forgot password" could reach nobody (26 Nov 2026).
 * The number was answered by its handset, so it is saved as VERIFIED.
 *
 * Never replaces a number that is already verified, and never throws: the
 * business and login already exist at this point and must not be undone.
 */
export async function saveProvedPhone(email: string, rawPhone: string): Promise<void> {
  const phone = digitsOnly(rawPhone);
  if (phone.length < 10 || phone.length > 15) return;
  const { row, available } = await readRow(email);
  if (!available || row?.verified_at) return;
  const now = new Date().toISOString();
  const { error } = await serviceDb().from("wa_user_recovery").upsert({
    email: key(email), phone, verified_at: now, set_by: "self", updated_at: now,
  }, { onConflict: "email" });
  if (error) throw new Error(error.message);
}

/**
 * Is there a password in the database for this address at all?
 *
 * An address that exists ONLY as the env ADMIN_USER has its password in
 * ADMIN_PASSWORD_HASH, where nothing here can write it — a reset would appear
 * to work and change nothing. A deactivated member is equally not resettable.
 */
async function hasResettableAccount(email: string): Promise<boolean> {
  const { data } = await db().from("wa_users").select("id, active").eq("email", key(email)).maybeSingle();
  return !!data && (data.active as boolean) !== false;
}

export type ResetOutcome = "ok" | "bad-code" | "weak-password" | "no-account";

/**
 * Spend the code and set a new password. Bumps token_version, so every session
 * that existed before the reset dies with it — if the reason for resetting was
 * that somebody else had the password, leaving their session alive would make
 * the whole exercise pointless.
 */
export async function resetPassword(identifier: string, code: string, newPassword: string): Promise<ResetOutcome> {
  if ((newPassword ?? "").trim().length < MIN_PASSWORD_LENGTH) return "weak-password";

  const email = await resolveAccount(identifier);
  if (!email) return "no-account";

  const { row } = await readRow(email);
  if (!usableForReset(row)) return "no-account";

  const v = await checkAccountCode(row.phone, code);
  if (!v.valid) return "bad-code";

  // No row — the address exists only as the env owner, whose password is not
  // ours to write. Deactivated — someone whose access was withdrawn must not be
  // able to let themselves back in with a code.
  const { data: user } = await db().from("wa_users").select("id, token_version, active").eq("email", key(email)).maybeSingle();
  if (!user || (user.active as boolean) === false) return "no-account";

  const { error } = await db().from("wa_users").update({
    password_hash: hashPassword(newPassword.trim()),
    token_version: ((user.token_version as number) ?? 0) + 1,
  }).eq("id", user.id);
  if (error) throw new Error(error.message);

  // An admin-set number was provisional: trusted enough to receive a code, not
  // yet proved. Using that code proves it — the handset demonstrably received
  // it, which is exactly what the enrolment flow asks for — so it stops being
  // provisional here rather than staying usable-but-unproved forever.
  if (!row.verified_at) {
    await serviceDb().from("wa_user_recovery")
      .update({ verified_at: new Date().toISOString(), updated_at: new Date().toISOString() })
      .eq("email", key(email));
  }
  return "ok";
}

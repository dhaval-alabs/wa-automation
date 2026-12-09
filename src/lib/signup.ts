// Self-serve tenant signup.
//
// Until now a business existed only if the owner created it by hand. This is
// the path where one creates itself, and it has two properties that decide the
// whole design.
//
// ── It is OFF unless switched on ─────────────────────────────────────────────
//
// MINDBIRD_SIGNUP=open. Same shape as MINDBIRD_TENANT_DB: shipping the code
// must not, by itself, open a public write path that creates rows. Without the
// flag the page says signup is closed and the endpoints refuse, so this can be
// deployed and reviewed before anyone can use it.
//
// ── BOTH the phone and the email are proved ─────────────────────────────────
//
// The phone is proved first and synchronously, over the OTP service that
// already exists and is already hardened — per-phone cooldown, a daily cap, an
// attempt limit and expiry, all enforced in the database. For a WhatsApp
// product the phone is the more meaningful identity anyway: it is the thing
// the business will actually operate on.
//
// The email used to be taken at face value, because nothing in this codebase
// could send one. That was a real hole rather than a cosmetic one:
// wa_users.email is the GLOBAL login identity (deliberately — login resolves a
// member before any tenant is known), so an open signup let anyone claim any
// address on the platform for the price of one WhatsApp number, and its real
// owner could never use the product.
//
// 0095 adds email_verified_at and mail.ts can now deliver, so signup sends a
// signed link. The proof is ASYNCHRONOUS: the business is created and usable
// immediately, and the address is marked proved whenever the link is followed.
// Blocking the account until then would punish a real customer for a slow mail
// server, and the phone — already proved — is what the product actually runs
// on.
//
// What is NOT optional is the ability to send at all: see signupOpen().
import { serviceDb } from "./supabase";
import { hashPassword } from "./team";
import { isOwnerAddress } from "./owneremail";
import { createTenant, normaliseSlug, slugProblem } from "./tenantadmin";
// The phone is proved with an account code, from the platform's own number (accountcodes.ts).
import { checkAccountCode } from "./accountcodes";
import { saveProvedPhone } from "./recovery";
import { mailConfigured, mailProblem } from "./mail";
import { siteUrl, siteUrlUsable } from "./links";
import type { Tenant } from "./tenant";

/** How long a self-serve trial runs before it needs a decision. */
export const TRIAL_DAYS = 14;

/**
 * Is public signup open?
 *
 * TWO conditions, and the second is a safety interlock rather than a setting.
 *
 * The flag alone used to be enough. But wa_users.email is the global login
 * identity and signup takes it on trust, so an open signup with no way to send
 * an email lets anyone permanently claim any address on the platform — for the
 * price of one WhatsApp number — and its real owner can never use the product.
 *
 * Rather than leaving that as a line in the runbook that somebody has to
 * remember on the day they flip the flag, opening the door REQUIRES a mail
 * transport that can actually deliver. The two cannot drift apart, because
 * there is no order of operations in which they can.
 *
 * mailConfigured() is false for the `log` transport on purpose: it prints to a
 * server console nobody outside the building can read, so it would satisfy
 * this gate while guaranteeing no address is ever proved.
 */
export function signupOpen(): boolean {
  if (!signupFlagOn()) return false;
  return signupSkipsEmailProof() || mailConfigured();
}

const flag = (): string => (process.env.MINDBIRD_SIGNUP ?? "").trim().toLowerCase();

/** The flag by itself — for telling "switched off" apart from "cannot deliver". */
export function signupFlagOn(): boolean {
  return flag() === "open" || flag() === OPEN_UNVERIFIED;
}

/**
 * The escape hatch, and why it is a third VALUE rather than a second variable.
 *
 * Signup needs to be usable before a mail provider exists — to test the flow,
 * and to onboard a business by hand while the domain is still being verified.
 * The phone is genuinely proved either way: the OTP is consumed over WhatsApp
 * before the tenant row is written, which is the identity this product
 * actually runs on. What is given up is the email, which is taken on trust and
 * never proved.
 *
 * That is a real cost and it is worth naming: wa_users.email is the GLOBAL
 * login identity, so an unproved address is a standing claim on someone else's
 * login. In a deployment nobody has the URL for that is an acceptable trade for
 * a few days. On a public signup page it is not, which is why this cannot be
 * reached by forgetting to set something — it has to be typed.
 *
 * One variable with three states rather than two variables, so there is no
 * arrangement in which they can disagree and no question about which wins.
 * "open-unverified" is not a value anybody sets by accident.
 */
const OPEN_UNVERIFIED = "open-unverified";

export function signupSkipsEmailProof(): boolean {
  return flag() === OPEN_UNVERIFIED;
}

/** Why signup is closed, when the operator meant it to be open. */
export function signupBlockedReason(): string | null {
  if (!signupFlagOn()) return null;          // deliberately closed; nothing to explain
  if (signupSkipsEmailProof()) return null;  // open on purpose, without the proof
  if (mailConfigured()) return null;
  return `${mailProblem()} Public signup stays closed until an email can be delivered, because an unverifiable address is a permanent claim on someone else's identity.`;
}

/**
 * Signup is open AND nothing is proving the email addresses it accepts.
 *
 * Separate from signupBlockedReason() because it is the opposite situation —
 * not "you meant to open this and it is shut", but "this is open and weaker
 * than it looks". Returns null once mail works, even if the flag still says
 * open-unverified, because at that point the proof is being sent anyway.
 */
export function signupUnverifiedWarning(): string | null {
  if (!signupOpen() || !signupSkipsEmailProof() || mailConfigured()) return null;
  return "MINDBIRD_SIGNUP=open-unverified — signup works and the phone is proved by WhatsApp OTP, but email addresses are accepted WITHOUT proof. Since wa_users.email is the global login identity, anyone signing up can claim any address. Intended for testing and hand-onboarding; set RESEND_API_KEY + MAIL_FROM and return the flag to `open` before this page is public.";
}

/**
 * Signup is open, mail works — and the confirmation link cannot be built.
 *
 * The third state, and the only one nobody chooses. The other two announce
 * themselves: signupBlockedReason() means the page is shut, and the warning
 * above is a value somebody typed on purpose. This one looks healthy from
 * every angle — the flag is set, Resend answers, signupOpen() is true, the
 * accounts are created and usable — and the only broken part is
 * NEXT_PUBLIC_SITE_URL, which defaults to localhost and is routinely left at a
 * copied-from-.env.example placeholder.
 *
 * The result is exactly the state the mail interlock exists to prevent: signup
 * open, addresses accepted, nothing proving them. sendVerification() refuses
 * to send a dead link, so the only other trace is one server log line.
 */
export function signupVerifyLinkBroken(): string | null {
  if (!signupOpen() || !mailConfigured() || siteUrlUsable()) return null;
  return `Signup is OPEN and email works, but NEXT_PUBLIC_SITE_URL is "${siteUrl()}" — a confirmation link built from it cannot be clicked in a mail client, so NO confirmation is being sent and every new address stays unproved. Set NEXT_PUBLIC_SITE_URL to the live domain and redeploy.`;
}

export interface SignupInput {
  businessName: string;
  yourName: string;
  email: string;
  password: string;
  phone: string;
  code: string;
}

export class SignupError extends Error {
  constructor(message: string, readonly field?: string, readonly status = 400) {
    super(message);
  }
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

/** Everything that can be judged without touching the database. */
export function validate(input: Partial<SignupInput>): SignupError | null {
  const businessName = (input.businessName ?? "").trim();
  if (!businessName) return new SignupError("What is the business called?", "businessName");
  if (businessName.length > 120) return new SignupError("That name is too long (120 characters max)", "businessName");

  const yourName = (input.yourName ?? "").trim();
  if (!yourName) return new SignupError("What should we call you?", "yourName");

  const email = (input.email ?? "").trim().toLowerCase();
  if (!EMAIL_RE.test(email)) return new SignupError("That does not look like an email address", "email");

  // Long rather than complex. A length floor is the requirement that actually
  // correlates with strength; a symbol rule mostly produces Password1! and a
  // note on a monitor.
  const password = input.password ?? "";
  if (password.length < 10) return new SignupError("Use at least 10 characters", "password");
  if (password.length > 200) return new SignupError("That password is too long", "password");

  const problem = slugProblem(normaliseSlug(businessName));
  if (problem) {
    return new SignupError(
      `We could not build a web address from "${businessName}" — try the business's plain name`,
      "businessName",
    );
  }
  return null;
}

/**
 * Is this email already a login on the platform?
 *
 * Checked BEFORE the tenant is created, because the tenant insert would
 * otherwise succeed and the user insert fail, leaving an empty business nobody
 * can sign in to and a slug quietly taken.
 *
 * serviceDb: wa_users.email is global by design, so this has to see every
 * tenant's members to answer honestly.
 */
export async function emailTaken(email: string): Promise<boolean> {
  // Reserved: the platform owner's address (owneremail.ts). Reported as taken,
  // like any other, so signup reveals nothing about whose it is.
  if (isOwnerAddress(email)) return true;
  const { data, error } = await serviceDb()
    .from("wa_users").select("id").eq("email", email.trim().toLowerCase()).maybeSingle();
  if (error) throw new SignupError("Could not check that email just now — try again", undefined, 503);
  return !!data;
}

/**
 * A slug that is free, derived from the business name.
 *
 * Suffixes -2, -3 … rather than refusing, because two businesses genuinely can
 * share a name and the person signing up should not have to invent a web
 * address to get past a form. Gives up after a few tries rather than looping.
 */
export async function freeSlug(businessName: string): Promise<string> {
  const base = normaliseSlug(businessName);
  for (let i = 0; i < 25; i++) {
    const candidate = i === 0 ? base : `${base}-${i + 1}`.slice(0, 40);
    if (slugProblem(candidate)) continue;
    const { data } = await serviceDb().from("tenants").select("id").eq("slug", candidate).maybeSingle();
    if (!data) return candidate;
  }
  throw new SignupError("That business name is already taken — try adding your city", "businessName");
}

export interface SignupResult {
  tenant: Tenant & { notes: string };
  user: { id: string; email: string; name: string };
}

/**
 * Create the business and its first admin, having proved the phone.
 *
 * Order matters and is not arbitrary: the OTP is consumed FIRST, so a failure
 * later cannot be retried against the same code, and the email is re-checked
 * immediately before the insert to narrow the window in which two people
 * signing up with the same address could both pass.
 */
export async function signup(input: SignupInput): Promise<SignupResult> {
  if (!signupOpen()) throw new SignupError("Signup is closed at the moment", undefined, 403);

  const bad = validate(input);
  if (bad) throw bad;

  const email = input.email.trim().toLowerCase();
  const phone = (input.phone ?? "").replace(/\D/g, "");

  const check = await checkAccountCode(phone, input.code ?? "");
  if (!check.valid) {
    throw new SignupError(
      check.reason === "expired" ? "That code has expired — send a new one"
      : check.reason === "too_many" ? "Too many wrong codes. Send a new one."
      : "That code is not right",
      "code",
    );
  }

  if (await emailTaken(email)) {
    throw new SignupError("That email already has an account here — sign in instead", "email");
  }

  const slug = await freeSlug(input.businessName);
  const trialEndsAt = new Date(Date.now() + TRIAL_DAYS * 86_400_000).toISOString();

  const tenant = await createTenant({
    name: input.businessName.trim(),
    slug,
    status: "trialing",
    trialEndsAt,
    notes: `Self-serve signup. Phone ${phone} verified by OTP.`,
  }, email);

  // Inserted with an EXPLICIT tenant_id rather than through saveUser(). There
  // is no tenant context during signup, so the column default would file the
  // platform's first customer under the company.
  const { data, error } = await serviceDb().from("wa_users").insert({
    tenant_id: tenant.id,
    email,
    name: input.yourName.trim(),
    role: "admin",
    active: true,
    password_hash: hashPassword(input.password),
  }).select("id,email,name").single();

  if (error || !data) {
    // The business exists and nobody can get into it. Say so plainly rather
    // than showing a generic failure that invites a second signup attempt,
    // which would fail on the slug and look like a different bug.
    console.error("[signup] tenant created but its first admin could not be", tenant.id, error);
    throw new SignupError(
      "Your workspace was created but the login could not be — contact support and quote " + slug,
      undefined, 500,
    );
  }

  // The phone was just proved by its handset: keep it as the recovery number,
  // or this owner can never use "Forgot password". Best effort — the account
  // exists and works either way.
  await saveProvedPhone(email, phone).catch(e => console.error("[signup] recovery number not saved", tenant.id, e instanceof Error ? e.message : e));

  return { tenant, user: { id: data.id as string, email: data.email as string, name: data.name as string } };
}

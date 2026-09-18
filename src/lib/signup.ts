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
// ── The phone is verified, not the email ────────────────────────────────────
//
// There is no mail infrastructure in this codebase — nothing sends an email, so
// there is no confirmation link and no way to prove an address belongs to the
// person typing it. That matters more than usual here, because wa_users.email
// is the GLOBAL login identity (deliberately: login resolves a member before
// any tenant is known). An unverified open signup would therefore let anyone
// permanently claim any email address on the platform, and the real owner of
// that address could never use it.
//
// So the thing proved is the WhatsApp number, over the OTP service that already
// exists and is already hardened — per-phone cooldown, a daily cap, an attempt
// limit and expiry, all enforced in the database rather than here. For a
// WhatsApp product the phone is the more meaningful identity anyway: it is the
// thing the business will actually operate on.
//
// The email is still taken at face value. That is a known gap, and it is a
// smaller one: a squatted address costs somebody a login name, where an
// unverified phone would cost a send.
import { serviceDb } from "./supabase";
import { hashPassword } from "./team";
import { createTenant, normaliseSlug, slugProblem } from "./tenantadmin";
import { verifyOtp } from "./otp";
import type { Tenant } from "./tenant";

/** How long a self-serve trial runs before it needs a decision. */
export const TRIAL_DAYS = 14;

export function signupOpen(): boolean {
  return (process.env.MINDBIRD_SIGNUP ?? "").trim().toLowerCase() === "open";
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

  const check = await verifyOtp(phone, input.code ?? "");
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

  return { tenant, user: { id: data.id as string, email: data.email as string, name: data.name as string } };
}

// One account, named in the environment, that may sign in without a second
// factor — so a Meta App Review reviewer can actually get in.
//
// ── Why this exists ──────────────────────────────────────────────────────────
//
// Meta App Review requires working test credentials, and a reviewer cannot
// complete a TOTP enrolment: they have no authenticator paired with this app,
// review is often partly automated, and a resubmission may be handled by a
// different person than the first one. Login here demands a second factor from
// EVERYONE — verify if enrolled, enrol if not — so without this a reviewer
// simply cannot see the product and the submission fails on access rather than
// on merit.
//
// ── Why an environment variable and not a setting ───────────────────────────
//
// Same reasoning as isPlatformOwner() in auth.ts, and for the same reason: a
// switch that weakens authentication must not live in data that an
// authenticated admin can edit. In the environment it takes a deploy to change
// and leaves a trace in the deployment history, and nobody who compromises an
// admin account can grant themselves an exemption by writing a row.
//
// ── What it does NOT do ──────────────────────────────────────────────────────
//
// It does not disable 2FA. It does not skip the password — credentials are
// still proven in full, and this only waives the SECOND factor, for ONE named
// address, on an account you create for the purpose. Everyone else's login is
// completely unchanged.
//
// It is meant to be removed when review is over. It cannot expire on its own —
// deliberately, because a review can be resubmitted weeks later and an
// exemption that vanished mid-review would look to Meta like broken
// credentials. Instead it is reported as a standing WARNING on the health
// board for as long as it is set, so "we forgot" is visible rather than quiet.

const norm = (s: string | undefined | null) => (s ?? "").trim().toLowerCase();

/** The exempt address, or null when the exemption is off (the normal state). */
export function reviewExemptEmail(): string | null {
  return norm(process.env.META_REVIEW_EMAIL) || null;
}

/**
 * May this address skip the second factor?
 *
 * Exact, case-insensitive match on one address. Deliberately not a list, a
 * domain or a pattern: every one of those turns a single named exception into
 * a category, and a category is what gets forgotten. If a second reviewer
 * account is genuinely needed, changing this to a list is a decision somebody
 * should have to make on purpose.
 */
export function isReviewExempt(email: string | null | undefined): boolean {
  const exempt = reviewExemptEmail();
  if (!exempt) return false;
  const given = norm(email);
  return !!given && given === exempt;
}

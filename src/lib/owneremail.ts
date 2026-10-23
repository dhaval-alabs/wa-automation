// The platform owner's address is reserved.
//
// The owner is an environment account (ADMIN_USER) with no wa_users row, which
// left the address free for anyone to take: a customer admin could add a team
// member under it, or a stranger sign up with it. auth.ts no longer treats the
// address alone as the owner (SessionUser.owner), and this keeps it from being
// held by anyone else at all — signup, adding a member and team login all
// refuse it.
//
// Its own module because team.ts and signup.ts need it and auth.ts imports
// team.ts, so the check cannot live in auth.ts without a cycle.

/** True when `email` is the platform owner's address, ignoring case and surrounding spaces. */
export function isOwnerAddress(email: string): boolean {
  const u = process.env.ADMIN_USER?.trim().toLowerCase();
  return !!u && email.trim().toLowerCase() === u;
}

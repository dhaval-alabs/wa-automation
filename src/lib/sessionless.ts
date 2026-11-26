// Shared by middleware.ts (which runs on the edge) and routescope.ts, so it
// imports nothing: the two must agree on exactly which admin routes may run
// without a session, and one list is how they cannot drift apart.

// The steps that CREATE a session, so they cannot require one. Each enforces
// its own authorisation instead: /login/2fa, /2fa/setup and /2fa/confirm all
// demand a signed pending ticket, and the passkey routes demand a signed
// challenge plus a WebAuthn assertion the browser will only produce for this
// exact origin.
//
// CSRF is not a gap here even though these skip the check below: every one of
// them takes its proof in the REQUEST BODY (a ticket) or as a signature bound
// to the origin, never from an ambient cookie — so a cross-site POST carries
// nothing that would make it succeed.
//
// Exact paths, never a prefix: /api/admin/2fa itself is the admin coverage and
// reset endpoint and must stay behind a session.
export const SESSIONLESS_AUTH_PATHS = new Set([
  "/api/admin/login",
  "/api/admin/login/2fa",
  "/api/admin/login/passkey/options",
  "/api/admin/login/passkey/verify",
  "/api/admin/2fa/setup",
  "/api/admin/2fa/confirm",
  // Forgot-password: reached by definition without a session. Neither grants
  // one — the second only sets a new password, leaving the second factor owed.
  "/api/admin/login/forgot",
  "/api/admin/login/forgot/verify",
  // The emailed reset link (lib/passwordreset.ts): same rule, sets a password only.
  "/api/admin/login/forgot/link",
]);

// Not sessionless — middleware still checks its cookie and the cross-site
// guard — but scoped() must let it run without a LIVE user, or a revoked
// session could never be cleared.
export const LOGOUT_PATH = "/api/admin/logout";

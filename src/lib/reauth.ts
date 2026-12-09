// "Type your password again" for changes that would let someone keep an account.
//
// Turning on two-factor and changing a confirmed recovery number both happen
// inside a session that is already open. An open session is exactly what a
// borrowed laptop or a stolen cookie gives someone, and either change would let
// them keep the account after the owner changes the password (their own
// authenticator, their own phone for resets). Asking for the password again
// means the session alone is not enough. Wrong guesses are throttled per
// account, the same way sign-in is (loginthrottle.ts).
import { checkCredentials, type SessionUser } from "./auth";
import { verifyTeamLogin } from "./team";
import { loginThrottle, recordLoginFailure, clearLoginFailures } from "./loginthrottle";

export type PasswordCheck = "ok" | "bad" | "throttled";

/** Is this the signed-in person's own password? Never another account's. */
export async function confirmPassword(user: Pick<SessionUser, "email">, password: string): Promise<PasswordCheck> {
  const email = user.email.trim().toLowerCase();
  const key = `reauth:${email}`;
  const gate = await loginThrottle(key, { failClosed: true });
  if (!gate.allowed) return "throttled";

  // The owner's password may live in the environment (ADMIN_PASSWORD_HASH);
  // everyone else's, and often the owner's too, is their member row.
  const ok = !!password && (checkCredentials(email, password)
    || (await verifyTeamLogin(email, password))?.email?.toLowerCase() === email);
  if (!ok) {
    await recordLoginFailure(key);
    return "bad";
  }
  await clearLoginFailures(key);
  return "ok";
}

export const PASSWORD_WRONG = "That password is not right.";
export const PASSWORD_THROTTLED = "Too many wrong passwords. Try again in 15 minutes.";

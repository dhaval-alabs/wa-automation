// Failed sign-ins, kept where the business can see them.
//
// The DPDP Rules (Rule 6) expect logs that let unauthorised access be detected
// and investigated, kept for a year. The sign-in throttle (loginthrottle.ts)
// is not that: its rows are pruned after a day, and a successful sign-in
// deletes the failures before it. So a failure on a REAL account is also
// written to that account's business activity log, which is kept, and which
// the business's admins can read.
//
// An address nobody has is not recorded anywhere: there is no business to
// tell, and logActivity would otherwise file it under the company by default.
// Never throws — a sign-in must not fail because its audit line did.

import { memberTenantId, logActivity } from "./team";

/** The caller's address as the platform saw it, or "" when unknown. */
export function clientIp(req: Request): string {
  const xff = req.headers.get("x-forwarded-for") ?? "";
  return xff.split(",")[0].trim() || req.headers.get("x-real-ip")?.trim() || "";
}

/** Record a failed sign-in step ("The password", "The 2FA code") on a real account. */
export async function logFailedSignIn(login: string, what: string, ip: string): Promise<void> {
  try {
    const email = String(login ?? "").trim().toLowerCase();
    if (!email.includes("@")) return;
    const tenantId = await memberTenantId(email);
    if (!tenantId) return;
    logActivity({ email, tenantId }, "auth.login.failed", `${what} was wrong (from ${ip || "an unknown address"})`);
  } catch { /* the sign-in answer matters more than its audit line */ }
}

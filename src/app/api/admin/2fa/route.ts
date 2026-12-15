import { NextResponse } from "next/server";
import { currentUser, requireRoleAdmin, mayManageAccount, isPlatformOwner } from "@/lib/auth";
import { ownerTenantId } from "@/lib/tenant";
import { listUsers, logActivity } from "@/lib/team";
import { enrolledEmails, resetTwoFactor, twoFactorStatus } from "@/lib/twofactor";
import { recoveryDirectory } from "@/lib/recovery";
import { passkeyCounts } from "@/lib/passkeys";
import { scoped } from "@/lib/routescope";
import { errorBody } from "@/lib/plainerror";

export const dynamic = "force-dynamic";

// Who is actually covered. "2FA for everyone" is only true if you can see it,
// and a missing migration 0079 makes the whole thing a no-op silently — so
// `available` is reported rather than hidden.
export const GET = scoped(async () => {
  if (!(await requireRoleAdmin())) return NextResponse.json({ error: "Admins only" }, { status: 403 });

  const owner = (process.env.ADMIN_USER ?? "").toLowerCase();
  const [enrolled, members, ownerStatus, recovery, passkeys] = await Promise.all([
    enrolledEmails(),
    listUsers(),
    twoFactorStatus(owner),
    // Masked, and behind this admin gate: enough for a human to check which
    // number is registered against whom, without turning it into a directory
    // of staff mobile numbers.
    recoveryDirectory(),
    // Same reasoning as recovery: a count, not the credentials themselves.
    passkeyCounts(),
  ]);
  const rec = (email: string) => recovery.get(email) ?? null;
  const pk = (email: string) => passkeys.get(email) ?? 0;

  // Everyone sees their OWN workspace's people here, the platform owner
  // included. The owner used to get every business's staff in this list: a
  // wall of other companies' names they can't act on. They now get one row
  // per account, with a risk level, in Owner → Security
  // (lib/securityposture.ts); this list stays about the team in front of you.
  const me = await currentUser();
  const isOwner = await isPlatformOwner();
  const visible = members.filter(m => m.tenantId === me?.tenantId);
  // The owner's row belongs on the list of the business the owner works in
  // (OWNER_TENANT_ID), which since 9 Dec 2026 is not Analytix Labs.
  const showOwner = !!owner && me?.tenantId === ownerTenantId();
  const rows = [
    ...(showOwner && !visible.some(m => m.email.toLowerCase() === owner) ? [{ email: owner, name: "Owner", role: "admin" as const, enrolled: enrolled.has(owner), recovery: rec(owner), passkeys: pk(owner) }] : []),
    ...visible.map(m => ({ email: m.email, name: m.name || m.email, role: m.role, enrolled: enrolled.has(m.email), recovery: rec(m.email), passkeys: pk(m.email) })),
  ];
  return NextResponse.json({
    available: ownerStatus.available,
    covered: rows.filter(r => r.enrolled).length,
    total: rows.length,
    users: rows,
    // Lets the screen point the owner at the every-account view.
    ownerSecurityPage: isOwner,
  });
});

// Clear someone's enrolment so they set it up again at their next sign-in —
// the lost-phone path. Deliberately admin-only and logged: it is the one action
// that takes an account back down to a password.
export const DELETE = scoped(async (req: Request) => {
  if (!(await requireRoleAdmin())) return NextResponse.json({ error: "Admins only" }, { status: 403 });
  let body: { email?: string };
  try { body = await req.json(); } catch { return NextResponse.json({ error: "Invalid JSON" }, { status: 400 }); }
  const email = (body.email ?? "").trim().toLowerCase();
  if (!email) return NextResponse.json({ error: "Which account?" }, { status: 400 });
  // Only accounts in the caller's own workspace (auth.ts, mayManageAccount).
  if (!(await mayManageAccount(email))) return NextResponse.json({ error: "No such member in this workspace" }, { status: 404 });

  try {
    await resetTwoFactor(email);
    logActivity(await currentUser(), "auth.2fa.reset", `cleared two-factor for ${email}`);
    return NextResponse.json({ success: true });
  } catch (err) {
    return NextResponse.json({ ...errorBody(err instanceof Error ? err.message : "Could not reset") }, { status: 500 });
  }
});

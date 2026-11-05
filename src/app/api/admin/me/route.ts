import { NextResponse } from "next/server";
import { currentUser, isPlatformOwner } from "@/lib/auth";
import { scoped } from "@/lib/routescope";
import { aiTenantId, isCompanyTenant } from "@/lib/ai-tenant";

export const dynamic = "force-dynamic";

// GET — who am I (drives role-based UI like hiding admin-only settings).
//
// `isOwner` is the platform-owner answer, not the admin-role one. The portal
// uses it to decide whether to offer the Mindbird owner view at all, so that
// reaching it never depends on knowing the URL — and so that a customer's
// admin, who holds the same role, is never shown a door they cannot open.
//
// Reported rather than inferred client-side from the email: the client does not
// know which account the deployment treats as the owner, and a second copy of
// that rule would be a second thing to get wrong.
export const GET = scoped(async () => {
  const user = await currentUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  // companyWorkspace: whether this is the company's own workspace, which has a
  // few screens written for its business alone. Display only; every such
  // route checks the tenant itself.
  return NextResponse.json({ user, isOwner: await isPlatformOwner(), companyWorkspace: isCompanyTenant(aiTenantId()) });
});

// The platform owner's view. Everything under this path is cross-tenant, so
// this gate is the boundary between running a business on Mindbird and running
// Mindbird.
//
// force-dynamic because the answer depends on who is asking. A statically
// cached shell here would be served to whoever arrived next, which for a page
// whose entire purpose is showing other people's data is the worst possible
// thing to cache.
//
// This is not the only check. Every /api/owner route re-checks independently,
// because the routes are addressable directly and a layout protects only what
// renders through it.

import { redirect } from "next/navigation";
import { isPlatformOwner } from "@/lib/auth";
import { OwnerShell } from "./_shell";

export const dynamic = "force-dynamic";

export default async function OwnerLayout({ children }: { children: React.ReactNode }) {
  // Back to the ordinary portal rather than the login page: a tenant admin who
  // lands here IS signed in, correctly, just not as the platform owner. Sending
  // them to /login would look like their session had broken.
  if (!(await isPlatformOwner())) redirect("/admin");
  return <OwnerShell>{children}</OwnerShell>;
}

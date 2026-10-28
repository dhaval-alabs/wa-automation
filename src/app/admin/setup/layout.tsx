// System setup is how Mindbird itself is run: its migrations, environment
// variable names and Supabase project. Only the platform owner sees it; an
// admin of a business on the platform is sent back to the ordinary portal,
// as /admin/owner does.
//
// Not the only check: /api/admin/system/setup and the checklist half of
// /api/admin/system/status re-check, because a layout protects only what
// renders through it.

import { redirect } from "next/navigation";
import { isPlatformOwner } from "@/lib/auth";

export const dynamic = "force-dynamic";

export default async function SetupLayout({ children }: { children: React.ReactNode }) {
  if (!(await isPlatformOwner())) redirect("/admin");
  return children;
}

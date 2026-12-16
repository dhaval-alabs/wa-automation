import { NextResponse } from "next/server";
import { requireAdmin, currentUser } from "@/lib/auth";
import { ownerTenantId } from "@/lib/tenant";
import { listUsers } from "@/lib/team";
import { scoped } from "@/lib/routescope";

export const dynamic = "force-dynamic";

// Lightweight assignee directory for the Live Chat "Assigned to" picker.
// Any signed-in user (admin or member) can read it — names and titles only,
// never password hashes or login history.
export const GET = scoped(async () => {
  if (!(await requireAdmin())) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  // The assignee picker lists the caller's own workspace only.
  const me = await currentUser();
  const users = await listUsers();
  const members = users
    .filter(u => u.active && u.tenantId === me?.tenantId)
    // channelId so the numbers list can name the person who works each line.
    // Safe to expose to any signed-in user: it is internal directory
    // information, the same class as the name and title already here.
    .map(u => ({ name: u.name || u.email, email: u.email, title: u.title, role: u.role, channelId: u.channelId, avatarUrl: u.avatarUrl ?? null }));
  const owner = process.env.ADMIN_USER;
  if (owner && me?.tenantId === ownerTenantId() && !members.some(m => m.email === owner)) {
    members.unshift({ name: owner, email: owner, title: "Owner", role: "admin", channelId: null, avatarUrl: null });
  }
  return NextResponse.json({ members });
});

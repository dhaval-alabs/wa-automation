import { featureGate, countGate, tenantRowCount } from "@/lib/featuregate";
import { NextResponse } from "next/server";
import { requireRoleAdmin, currentUser, isPlatformOwner, mayManageAccount } from "@/lib/auth";
import { listUsers, saveUser, deleteUser, logActivity, memberById } from "@/lib/team";
import { isOwnerAddress } from "@/lib/owneremail";
import { COMPANY_TENANT_ID } from "@/lib/tenant";
import { asTeam, asRole } from "@/lib/teams";
import { errorMessage } from "@/lib/errors";
import { claimForAccount } from "@/lib/recovery";
import { scoped } from "@/lib/routescope";
import { errorBody, plainError } from "@/lib/plainerror";

export const dynamic = "force-dynamic";

// Team management is admin-only (owner or admin-role members).
export const GET = scoped(async () => {
  if (!(await requireRoleAdmin())) return NextResponse.json({ error: "Admins only" }, { status: 403 });
  try {
    // Everyone sees their OWN workspace's people here, the platform owner
    // included. The owner used to get every business's staff in this list —
    // inside a business's own workspace (9 Dec 2026). The every-account view is
    // Owner → Security, exactly as for the 2FA list. db() also confines
    // listUsers to the asking business (scopedclient.ts); this filter is kept
    // so the screen stays correct on its own.
    const me = await currentUser();
    const all = await listUsers();
    const users = all.filter(u => u.tenantId === me?.tenantId);
    return NextResponse.json({ users, owner: (await isPlatformOwner()) || me?.tenantId === COMPANY_TENANT_ID ? process.env.ADMIN_USER ?? null : null });
  } catch (err) {
    return NextResponse.json({ users: [], notice: plainError(err) });
  }
});

// POST — create/update a member. Body: { id?, email, name, role, password?, active?, team?, channelId?, phone? }
export const POST = scoped(async (req: Request) => {
  if (!(await requireRoleAdmin())) return NextResponse.json({ error: "Admins only" }, { status: 403 });
  let body: { id?: string; email?: string; name?: string; title?: string; role?: string; password?: string; active?: boolean; team?: string | null; channelId?: string | null; phone?: string };
  try { body = await req.json(); } catch { return NextResponse.json({ error: "Invalid JSON" }, { status: 400 }); }
  if (!body.email?.trim()) return NextResponse.json({ error: "email required" }, { status: 400 });
  // Editing by id: only a member of the caller's own workspace, and the
  // owner's own row only by the owner (auth.ts, mayManageAccount). Nor may an
  // edit move another member onto the owner's address.
  let reactivating = false;
  if (body.id) {
    const target = await memberById(body.id);
    if (!target || !(await mayManageAccount(target.email))) return NextResponse.json({ error: "No such member in this workspace" }, { status: 404 });
    if (isOwnerAddress(body.email) && !isOwnerAddress(target.email)) return NextResponse.json({ error: "That email address is reserved. Use a different one." }, { status: 400 });
    // saveUser writes `active: body.active ?? true`, so an edit that omits it
    // also switches a deactivated member back on.
    reactivating = !target.active && body.active !== false;
  }
  const me = await currentUser();
  // Plan limits (entitlements.ts): a new person needs a free seat; teams and
  // the lead role are part of Scale. Editing an active person never needs a
  // seat — but switching a deactivated one back on does. Seats count ACTIVE
  // members, so "deactivate, add someone, reactivate" used to put any number
  // of people on a plan's seats.
  if (!body.id || reactivating) {
    const full = await countGate("seats", await tenantRowCount("wa_users", { active: true }));
    if (full) return full;
  }
  if ((body.team ?? null) !== null || body.role === "lead") {
    const gate = await featureGate("teams");
    if (gate) return gate;
  }
  try {
    const user = await saveUser({
      id: body.id,
      tenantId: me?.tenantId,
      email: body.email,
      name: body.name ?? "",
      title: body.title ?? "",
      role: asRole(body.role),   // anything unrecognised falls to member, never up to admin
      password: body.password,
      active: body.active,
      // Only forwarded when the client actually sent the field, so an older
      // client can still edit a member without silently clearing their team.
      ...("team" in body ? { team: asTeam(body.team) } : {}),
      ...("channelId" in body ? { channelId: body.channelId || null } : {}),
    });
    // Recorded UNVERIFIED — the person proves it themselves the first time they
    // sign in. Saved after the member, and never allowed to fail the save: a
    // missing recovery number is a nudge in Settings, not a reason the account
    // could not be created.
    let notice: string | undefined;
    if (body.phone?.trim()) {
      try { await claimForAccount(user.email, body.phone); }
      catch (err) { notice = `Member saved, but the recovery number was not: ${errorMessage(err)}`; }
    }
    logActivity(await currentUser(), body.id ? "team.update" : "team.add", `${user.email} (${user.role}${user.team ? ` · ${user.team}` : ""})`);
    return NextResponse.json({ success: true, user, ...(notice ? { notice } : {}) });
  } catch (err) {
    // Our own validation messages are already written for the person editing
    // the team; the schema hint below would only confuse them.
    const msg = errorMessage(err);
    if (/must be pinned to a team|migration 0076|reserved/i.test(msg)) return NextResponse.json({ ...errorBody(msg) }, { status: 400 });
    return NextResponse.json({ error: `${msg} — is migration 0014_team.sql applied?` }, { status: 500 });
  }
});

export const DELETE = scoped(async (req: Request) => {
  if (!(await requireRoleAdmin())) return NextResponse.json({ error: "Admins only" }, { status: 403 });
  let body: { id?: string; email?: string };
  try { body = await req.json(); } catch { return NextResponse.json({ error: "Invalid JSON" }, { status: 400 }); }
  if (!body.id) return NextResponse.json({ error: "id required" }, { status: 400 });
  const target = await memberById(body.id);
  if (!target || !(await mayManageAccount(target.email))) return NextResponse.json({ error: "No such member in this workspace" }, { status: 404 });
  try {
    await deleteUser(body.id);
    logActivity(await currentUser(), "team.remove", body.email ?? body.id);
    return NextResponse.json({ success: true });
  } catch (err) {
    return NextResponse.json(errorBody(err), { status: 500 });
  }
});

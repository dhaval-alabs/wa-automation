// Team members + activity log. The env ADMIN_USER stays the owner account;
// wa_users rows are additional members with their own passwords and roles.
// Everything degrades gracefully when migration 0014 isn't applied.

import { randomBytes, scryptSync, timingSafeEqual } from "crypto";
import { db, serviceDb } from "./supabase";
import { contextTenantId } from "./tenantfilter";
import { currentTenantId, callerTenantId } from "./tenantstore";
import { asTenantId, COMPANY_TENANT_ID, ownerTenantId } from "./tenant";
import { asTeam, asRole, type Team, type Role } from "./teams";
import { isOwnerAddress } from "./owneremail";

export interface TeamUser {
  id: string;
  email: string;
  name: string;
  title: string;             // role/persona label, e.g. "Sales Counsellor"
  role: Role;
  active: boolean;
  tokenVersion: number;
  lastLoginAt: string | null;
  createdAt: string;
  team: Team | null;         // which team's numbers this member may work (0073)
  channelId: string | null;  // the number this member personally works (0075); null = shared lines / no line
  tenantId: string;          // which business this member belongs to (0083)
  avatarUrl: string | null;  // profile photo (0137), set only through /api/admin/profile
}

function mapUser(r: Record<string, unknown>): TeamUser {
  return {
    id: r.id as string,
    email: r.email as string,
    name: (r.name as string) ?? "",
    title: (r.title as string) ?? "",
    role: asRole(r.role),
    active: (r.active as boolean) ?? true,
    tokenVersion: (r.token_version as number) ?? 0,
    lastLoginAt: (r.last_login_at as string | null) ?? null,
    createdAt: r.created_at as string,
    team: asTeam(r.team),
    channelId: (r.channel_id as string | null) ?? null,
    tenantId: asTenantId(r.tenant_id),
    avatarUrl: (r.avatar_url as string | null | undefined) ?? null,
  };
}

// Live auth state for a member, read on every request by verifySession so that
// deactivation and role changes take effect immediately (not at token expiry).
// Returns null when the user is gone/inactive or the table is missing.
export interface MemberAuthState { role: Role; tokenVersion: number; team: Team | null; tenantId: string }
export async function getMemberAuthState(email: string): Promise<MemberAuthState | null> {
  const key = email.trim().toLowerCase();
  const read = async (cols: string) =>
    db().from("wa_users").select(cols).eq("email", key).maybeSingle();
  try {
    // Selecting a column that does not exist yet throws — and this function
    // returning null LOGS THE MEMBER OUT, so a deploy that lands before its
    // migration would sign out the whole team. `team` (0073) hit this first;
    // `tenant_id` (0083) is the same shape of risk.
    //
    // So the columns are tried richest-first and the ladder degrades one rung
    // at a time. Each rung drops only the newest column, because the absent one
    // is always the newest: an older deployment is missing a suffix of this
    // list, never a hole in the middle.
    const LADDER = [
      "role, active, token_version, team, tenant_id",
      "role, active, token_version, team",
      "role, active, token_version",
    ];
    let data: unknown = null, error: { code?: string } | null = null;
    for (const cols of LADDER) {
      ({ data, error } = await read(cols) as { data: unknown; error: { code?: string } | null });
      if (!error) break;
      if (error.code !== "42703" && error.code !== "PGRST204") break; // a real failure, not a missing column
    }
    if (error) throw error;
    const row = data as Record<string, unknown> | null;
    if (!row || !(row.active as boolean)) return null;
    // Absent column or null value both mean "before tenancy", and the company
    // is the only tenant that can mean. See asTenantId.
    const tenantId = asTenantId(row.tenant_id);
    // A workspace asked to be deleted goes dark: its people's LIVE sessions
    // end too, not just new sign-ins (tenantdelete.ts). This is the check every
    // request, the 2FA steps and the passkey sign-in all pass through.
    if (await workspaceGone(tenantId)) return null;
    return {
      role: asRole(row.role),
      tokenVersion: (row.token_version as number) ?? 0,
      team: asTeam(row.team),
      tenantId,
    };
  } catch {
    return null;
  }
}

/**
 * Has this workspace been marked for deletion (dark, due or purged)?
 *
 * Read on the service client: tenants is a platform table. Degrades OPEN on
 * any failure, exactly like tenantdelete.ts signInBlockedReason and for the
 * same reason — this runs on every request of every member, and an unreadable
 * tenants table must not log out the whole platform. The guarantee that does
 * not depend on this read is revokeAllSessions(), which deletion must call.
 */
async function workspaceGone(tenantId: string): Promise<boolean> {
  if (tenantId === COMPANY_TENANT_ID) return false;
  try {
    const { data, error } = await serviceDb().from("tenants").select("deleted_at").eq("id", tenantId).maybeSingle();
    if (error || !data) return false;
    return !!(data as { deleted_at?: string | null }).deleted_at;
  } catch {
    return false;
  }
}

/**
 * Sign every member of a workspace out everywhere, now.
 *
 * Bumps each member's token_version, which verifySession compares on every
 * request — so a seven-day cookie dies on its next use whether or not the
 * tenants read in getMemberAuthState succeeds. For deleting a workspace
 * (tenantdelete.ts requestDeletion must call it). Refuses the company: there
 * is no reason to log the operator's whole team out, and a slip here would.
 *
 * Returns how many members were revoked. Throws if any bump failed, so the
 * caller can say the deletion did not fully take.
 */
export async function revokeAllSessions(tenantId: string): Promise<number> {
  if (!tenantId) throw new Error("revokeAllSessions needs a workspace");
  if (tenantId === COMPANY_TENANT_ID) throw new Error("The company workspace's sessions are not revoked wholesale.");
  const { data, error } = await serviceDb().from("wa_users").select("id, token_version").eq("tenant_id", tenantId);
  if (error) throw new Error(`Could not list the workspace's members: ${error.message}`);
  let n = 0;
  for (const r of (data ?? []) as { id: string; token_version: number | null }[]) {
    const { error: e } = await serviceDb().from("wa_users")
      .update({ token_version: (r.token_version ?? 0) + 1 }).eq("id", r.id).eq("tenant_id", tenantId);
    if (e) throw new Error(`Could not sign a member out: ${e.message}`);
    n++;
  }
  return n;
}

/** A member row's address, workspace and on/off state, by id; null when there is none. */
export async function memberById(id: string): Promise<{ email: string; tenantId: string; active: boolean } | null> {
  const { data, error } = await db().from("wa_users").select("*").eq("id", id).maybeSingle();
  if (error || !data) return null;
  return { email: String(data.email ?? ""), tenantId: asTenantId(data.tenant_id), active: (data.active as boolean | null) ?? true };
}

/**
 * Which workspace a member row belongs to, active or not; null when there is
 * no such member. For deciding who may manage an account (auth.ts,
 * mayManageAccount) — unlike getMemberAuthState, a deactivated member still
 * counts, so an admin can reset their 2FA before reactivating them.
 */
export async function memberTenantId(email: string): Promise<string | null> {
  const key = email.trim().toLowerCase();
  let { data, error } = await db().from("wa_users").select("tenant_id").eq("email", key).maybeSingle();
  // 0083 not applied: every row is the company's (asTenantId).
  if (error && (error.code === "42703" || error.code === "PGRST204")) {
    ({ data, error } = await db().from("wa_users").select("id").eq("email", key).maybeSingle());
  }
  if (error || !data) return null;
  return asTenantId((data as Record<string, unknown>).tenant_id);
}

// ── Passwords (scrypt, no external deps) ──────────────────────────────────────
export function hashPassword(password: string): string {
  const salt = randomBytes(16).toString("hex");
  const hash = scryptSync(password, salt, 64).toString("hex");
  return `${salt}:${hash}`;
}

export function verifyPassword(password: string, stored: string): boolean {
  const [salt, hash] = stored.split(":");
  if (!salt || !hash) return false;
  const candidate = scryptSync(password, salt, 64);
  const expected = Buffer.from(hash, "hex");
  return candidate.length === expected.length && timingSafeEqual(candidate, expected);
}

// ── CRUD ──────────────────────────────────────────────────────────────────────
export async function listUsers(): Promise<TeamUser[]> {
  try {
    const { data, error } = await db().from("wa_users").select("*").order("created_at", { ascending: true });
    if (error) throw error;
    return (data ?? []).map(mapUser);
  } catch { return []; }     // table missing → owner-only mode
}

export async function saveUser(input: { id?: string; email: string; name: string; title?: string; role: Role; password?: string; active?: boolean; team?: Team | null; channelId?: string | null; tenantId?: string }): Promise<TeamUser> {
  // A lead is scoped through their team, so a lead without one comes back
  // UNRESTRICTED from visibleChannelIds — the whole inbox, which is the exact
  // opposite of what the role means. Refused here as well as by 0076's
  // constraint, because the constraint may not be applied yet.
  if (input.role === "lead" && !input.team) throw new Error("A team lead must be pinned to a team — pick one above.");
  // No NEW member may take the owner's address (owneremail.ts). The owner's
  // own existing row is edited through the team route, which lets only the
  // platform owner touch it.
  if (!input.id && isOwnerAddress(input.email)) throw new Error("That email address is reserved. Use a different one.");
  const row: Record<string, unknown> = {
    email: input.email.trim().toLowerCase(),
    name: input.name.trim(),
    title: (input.title ?? "").trim(),
    role: input.role,
    active: input.active ?? true,
    // Only written when the caller sends it, so a client that predates 0073
    // keeps saving members instead of 500ing on an unknown column.
    ...(input.team !== undefined ? { team: input.team } : {}),
    ...(input.channelId !== undefined ? { channel_id: input.channelId || null } : {}),
    // A new member joins the adder's workspace. Left to the column default it
    // would be the company whenever isolation is off (the default is
    // coalesce(current_tenant(), company), and the service client has none).
    ...(!input.id && input.tenantId ? { tenant_id: input.tenantId } : {}),
  };
  if (input.password?.trim()) row.password_hash = hashPassword(input.password.trim());
  if (!input.id && !row.password_hash) throw new Error("Password is required for a new member");
  const run = (r: Record<string, unknown>) => input.id
    ? db().from("wa_users").update(r).eq("id", input.id).select().single()
    : db().from("wa_users").insert(r).select().single();
  let { data, error } = await run(row);
  // 0075 not applied yet — drop just `channel_id` and keep the member editable.
  if (error && (error.code === "42703" || error.code === "PGRST204") && "channel_id" in row) {
    delete row.channel_id;
    ({ data, error } = await run(row));
  }
  // 0073 not applied yet — drop just `team` and keep the member editable.
  if (error && (error.code === "42703" || error.code === "PGRST204") && "team" in row) {
    delete row.team;
    ({ data, error } = await run(row));
  }
  // 0076 not applied yet — the old check constraint still says ('admin','member'),
  // so a lead is rejected by the database. Say that, rather than surfacing a
  // bare constraint name to whoever is editing the team.
  if (error && (error.code === "23514" || /role_check|lead_needs_team/i.test(error.message ?? "")) && input.role === "lead") {
    throw new Error("Team leads need migration 0076_team_lead_role.sql applied first. Until then, save this person as a Member.");
  }
  if (error && /title/i.test(error.message)) {
    // Pre-0015 schema (no title column) — save the rest so nothing blocks.
    delete row.title;
    ({ data, error } = await run(row));
  }
  if (error) throw error;
  const saved = mapUser(data as Record<string, unknown>);
  // Changing the password invalidates existing sessions (log out everywhere).
  if (input.id && input.password?.trim()) {
    try {
      await db().from("wa_users").update({ token_version: saved.tokenVersion + 1 }).eq("id", input.id);
      saved.tokenVersion += 1;
    } catch { /* token_version column missing (pre-0030) — ignore */ }
  }
  return saved;
}

export async function deleteUser(id: string): Promise<void> {
  const { error } = await db().from("wa_users").delete().eq("id", id);
  if (error) throw error;
}

// Login check against wa_users (the env admin is handled separately).
export async function verifyTeamLogin(email: string, password: string): Promise<TeamUser | null> {
  try {
    const { data } = await db().from("wa_users").select("*").eq("email", email.trim().toLowerCase()).maybeSingle();
    if (!data || !(data.active as boolean)) return null;
    // The owner's own member row lives in the owner's business (ownerTenantId)
    // and keeps working. A row under the owner's address anywhere else is refused.
    if (isOwnerAddress(email) && asTenantId(data.tenant_id) !== ownerTenantId()) return null;
    if (!verifyPassword(password, data.password_hash as string)) return null;
    await db().from("wa_users").update({ last_login_at: new Date().toISOString() }).eq("id", data.id);
    return mapUser(data as Record<string, unknown>);
  } catch { return null; }
}

// ── Activity log ──────────────────────────────────────────────────────────────
export interface ActivityEntry { id: string; userEmail: string; userName: string; action: string; detail: string; at: string }

// Fire-and-forget — audit logging must never break the action being logged.
//
// Filed under the ACTOR's business. The column default is the context's tenant,
// and the sign-in / forgot-password routes have no context — so another
// business's member signing in or resetting a password landed in the COMPANY's
// audit log. The session user carries its tenant; for an email alone (forgot
// password) it is looked up, and only when no context already decides it.
export function logActivity(actor: { email: string; name?: string; tenantId?: string | null } | null, action: string, detail = ""): void {
  if (!actor?.email) return;
  const email = actor.email;
  void (async () => {
    const tenantId = actor.tenantId ?? (contextTenantId() ? null : await memberTenantId(email).catch(() => null));
    await db().from("wa_activity_log").insert({
      user_email: email,
      user_name: actor.name ?? "",
      action,
      detail: detail.slice(0, 500),
      ...(tenantId ? { tenant_id: tenantId } : {}),
    });
  })().then(() => undefined, () => undefined);
}

/**
 * The asking business's audit trail.
 *
 * Filtered by business explicitly: with isolation off db() is the service
 * client, so every workspace's admins read the COMPANY's log (and everyone
 * else's). No business recorded = nobody asked through a session, and the
 * answer is nothing rather than everything.
 */
export async function listActivity(limit = 200): Promise<ActivityEntry[]> {
  const tenantId = currentTenantId() ?? callerTenantId();
  if (!tenantId) return [];
  try {
    const { data, error } = await db().from("wa_activity_log").select("*").eq("tenant_id", tenantId).order("at", { ascending: false }).limit(Math.min(500, limit));
    if (error) throw error;
    return (data ?? []).map(r => ({
      id: r.id as string,
      userEmail: r.user_email as string,
      userName: (r.user_name as string) ?? "",
      action: r.action as string,
      detail: (r.detail as string) ?? "",
      at: r.at as string,
    }));
  } catch { return []; }
}

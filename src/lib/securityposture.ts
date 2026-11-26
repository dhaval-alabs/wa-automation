// The cross-business read behind the owner's Security screen. The levels and
// what they mean are in securitylevels.ts.

import { serviceDb } from "./supabase";
import { listTenants, COMPANY_TENANT_ID } from "./tenant";
import { accountSecurity, LEVEL_ORDER, type AccountSecurity, type PersonSecurity } from "./securitylevels";

export { accountSecurity, LEVEL_LABEL, LEVEL_ORDER } from "./securitylevels";
export type { SecurityLevel, PersonSecurity, AccountSecurity } from "./securitylevels";

// PostgREST returns at most 1,000 rows per request whatever .limit() says, so
// a single select would quietly drop everyone past the thousandth person and
// report their business on whoever was left. Read in pages, in a stable order.
const PAGE = 1000;
async function readAll(table: string, columns: string, orderBy: string): Promise<{ data: Record<string, unknown>[]; error: { message: string } | null }> {
  const out: Record<string, unknown>[] = [];
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await serviceDb().from(table).select(columns).order(orderBy).range(from, from + PAGE - 1);
    if (error) return { data: [], error };
    const rows = (data ?? []) as unknown as Record<string, unknown>[];
    out.push(...rows);
    if (rows.length < PAGE) return { data: out, error: null };
  }
}

export interface AccountSecurityRow extends AccountSecurity {
  tenantId: string;
  name: string;
  slug: string;
  status: string;
}

export interface SecurityReport {
  /** False when a security table can't be read: then nothing is claimed about anyone. */
  available: boolean;
  problem: string | null;
  accounts: AccountSecurityRow[];
}

/**
 * Every account's level. Cross-business by design, so only an owner-gated
 * route may call it. Reads with errors CHECKED: the helpers elsewhere turn a
 * missing table into an empty set, which here would brand every business
 * "High risk" — or, worse, a missing users table would make them all look
 * empty and fine.
 */
export async function securityReport(): Promise<SecurityReport> {
  const [users, twoFa, passkeys, recovery] = await Promise.all([
    readAll("wa_users", "email, role, active, tenant_id", "email"),
    readAll("wa_user_2fa", "email, confirmed_at", "email"),
    readAll("wa_user_passkeys", "email, credential_id", "credential_id"),
    readAll("wa_user_recovery", "email, verified_at", "email"),
  ]);
  const missing = [
    users.error && "the team (wa_users)",
    twoFa.error && "two-factor (0079)",
    passkeys.error && "passkeys (0080)",
    recovery.error && "recovery numbers (0081)",
  ].filter(Boolean);
  if (missing.length) return { available: false, problem: `Couldn't read ${missing.join(", ")}. Nothing is shown rather than a guess.`, accounts: [] };

  const lower = (s: unknown) => String(s ?? "").trim().toLowerCase();
  const enrolled = new Set(((twoFa.data ?? []) as { email: string; confirmed_at: string | null }[]).filter(r => r.confirmed_at).map(r => lower(r.email)));
  const pk = new Map<string, number>();
  for (const r of (passkeys.data ?? []) as { email: string }[]) pk.set(lower(r.email), (pk.get(lower(r.email)) ?? 0) + 1);
  const recovered = new Set(((recovery.data ?? []) as { email: string; verified_at: string | null }[]).filter(r => r.verified_at).map(r => lower(r.email)));
  const person = (email: string, role: string): PersonSecurity => ({
    role, twoFactor: enrolled.has(email), passkeys: pk.get(email) ?? 0, recoveryVerified: recovered.has(email),
  });

  const byTenant = new Map<string, PersonSecurity[]>();
  for (const u of (users.data ?? []) as { email: string; role: string; active: boolean | null; tenant_id: string | null }[]) {
    if (u.active === false) continue;   // a deactivated person can't sign in
    // Kept: owner console. A null tenant_id is a pre-0083/0098 row, which is the company's (tenant.ts asTenantId).
    const t = u.tenant_id ?? COMPANY_TENANT_ID;
    byTenant.set(t, [...(byTenant.get(t) ?? []), person(lower(u.email), u.role)]);
  }
  // The platform owner is an environment account with no wa_users row; they
  // sign in to the company's workspace as its admin.
  const owner = lower(process.env.ADMIN_USER);
  if (owner && !((users.data ?? []) as { email: string }[]).some(u => lower(u.email) === owner)) {
    byTenant.set(COMPANY_TENANT_ID, [...(byTenant.get(COMPANY_TENANT_ID) ?? []), person(owner, "admin")]);
  }

  const tenants = await listTenants();
  const accounts = tenants.map(t => ({
    tenantId: t.id, name: t.name, slug: t.slug, status: t.status,
    ...accountSecurity(byTenant.get(t.id) ?? []),
  }));
  accounts.sort((a, b) => LEVEL_ORDER.indexOf(a.level) - LEVEL_ORDER.indexOf(b.level) || a.name.localeCompare(b.name));
  return { available: true, problem: null, accounts };
}

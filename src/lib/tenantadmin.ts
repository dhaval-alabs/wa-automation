// Creating and changing tenants, and recording who did it.
//
// Everything tenant-related until now has been read-only. Onboarding a customer
// meant writing SQL against production by hand, and suspending one for
// non-payment was not possible at all. This is the write half.
//
// Every function here uses serviceDb(). `tenants`, `wa_plans` and `tenant_audit`
// are platform tables: a tenant-confined client has no policy for them and
// would see nothing, and more to the point there is no such thing as a tenant
// legitimately editing the register of tenants.
import { serviceDb } from "./supabase";
import { COMPANY_TENANT_ID, ownerTenantId, asTenantId, type Tenant } from "./tenant";
import { normalisePlan } from "./plantiers";

const STATUSES = ["active", "trialing", "grace", "suspended", "cancelled"] as const;
export type TenantStatus = (typeof STATUSES)[number];

// Slugs that would collide with a route or read as something they are not.
// Short rather than exhaustive: the check below also refuses anything that is
// not plainly a name, so this only has to cover words that ARE plainly names.
const RESERVED = new Set([
  "admin", "api", "owner", "app", "www", "login", "logout", "crm", "widget",
  "static", "public", "assets", "health", "status", "billing", "support",
  "mindbird", "internal", "test", "new", "null", "undefined",
]);

/** Fold a typed name into a candidate slug. Never throws; may return "". */
export function normaliseSlug(raw: string): string {
  return (raw || "")
    .toLowerCase()
    .normalize("NFKD").replace(/[̀-ͯ]/g, "")   // strip accents
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);
}

/**
 * Why this slug is unacceptable, or null if it is fine.
 *
 * A slug is a permanent public identifier, so this refuses rather than silently
 * correcting: a tenant that asked for "Acme Ltd." and got "acme-ltd" without
 * being told would find out from a URL.
 */
export function slugProblem(slug: string): string | null {
  if (!slug) return "A slug is required";
  if (slug.length < 2) return "Too short — use at least 2 characters";
  if (slug.length > 40) return "Too long — use at most 40 characters";
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug)) {
    return "Use lowercase letters, numbers and single hyphens (no leading, trailing or doubled hyphens)";
  }
  if (RESERVED.has(slug)) return `"${slug}" is reserved`;
  return null;
}

export interface AuditEntry {
  id: string;
  tenantId: string | null;
  actorEmail: string;
  action: string;
  detail: Record<string, unknown>;
  at: string;
}

/**
 * Record an owner action.
 *
 * Never throws. An audit write that failed must not roll back the change it
 * describes — the change has already happened, and turning a successful
 * suspension into an error message would leave the owner believing it did not
 * take effect. It is logged loudly instead, because a silent gap in an audit
 * trail is worth noticing.
 */
export async function recordTenantAudit(
  actorEmail: string, action: string, tenantId: string | null, detail: Record<string, unknown> = {},
): Promise<void> {
  try {
    const { error } = await serviceDb().from("tenant_audit").insert({
      tenant_id: tenantId, actor_email: actorEmail, action, detail,
    });
    if (error) throw error;
  } catch (e) {
    console.error("[tenantadmin] AUDIT WRITE FAILED", { action, tenantId, actorEmail }, e);
  }
}

export async function listTenantAudit(tenantId: string | null, limit = 50): Promise<AuditEntry[]> {
  let q = serviceDb().from("tenant_audit")
    .select("id,tenant_id,actor_email,action,detail,created_at")
    .order("created_at", { ascending: false })
    .limit(Math.min(200, Math.max(1, limit)));
  if (tenantId) q = q.eq("tenant_id", tenantId);
  const { data, error } = await q;
  if (error) throw new Error(error.message);
  return (data ?? []).map(r => ({
    id: r.id as string,
    tenantId: (r.tenant_id as string | null) ?? null,
    actorEmail: r.actor_email as string,
    action: r.action as string,
    detail: (r.detail as Record<string, unknown>) ?? {},
    at: r.created_at as string,
  }));
}

function mapTenant(r: Record<string, unknown>): Tenant & { notes: string } {
  return {
    id: asTenantId(r.id),
    name: (r.name as string) ?? "",
    slug: (r.slug as string) ?? "",
    status: ((r.status as string) ?? "active") as Tenant["status"],
    createdAt: (r.created_at as string) ?? "",
    plan: (r.plan as string | null) ?? null,
    trialEndsAt: (r.trial_ends_at as string | null) ?? null,
    renewsAt: (r.renews_at as string | null) ?? null,
    graceUntil: (r.grace_until as string | null) ?? null,
    gstin: (r.gstin as string | null) ?? null,
    deletedAt: (r.deleted_at as string | null) ?? null,
    purgeAfter: (r.purge_after as string | null) ?? null,
    notes: (r.notes as string) ?? "",
  };
}

export async function getTenant(id: string): Promise<(Tenant & { notes: string }) | null> {
  const { data, error } = await serviceDb().from("tenants").select("*").eq("id", id).maybeSingle();
  if (error) throw new Error(error.message);
  return data ? mapTenant(data as Record<string, unknown>) : null;
}

export interface NewTenant {
  name: string;
  slug: string;
  status?: TenantStatus;
  plan?: string | null;
  trialEndsAt?: string | null;
  notes?: string;
}

/**
 * Provision a tenant.
 *
 * This creates the REGISTER ROW and nothing else. The tenant has no WhatsApp
 * number, no team member and no channel until somebody adds them, so it cannot
 * send or receive anything yet — which is the correct starting state, not an
 * oversight. Provisioning and onboarding are separate on purpose: creating the
 * row is reversible bookkeeping, connecting a customer's WhatsApp number to
 * Meta is not.
 */
export async function createTenant(input: NewTenant, actorEmail: string): Promise<Tenant & { notes: string }> {
  const name = (input.name ?? "").trim();
  if (!name) throw new Error("A name is required");
  if (name.length > 120) throw new Error("Name is too long (120 characters max)");

  const slug = normaliseSlug(input.slug || name);
  const problem = slugProblem(slug);
  if (problem) throw new Error(problem);

  const status = input.status ?? "trialing";
  if (!STATUSES.includes(status)) throw new Error(`Unknown status "${status}"`);

  const row = {
    name,
    slug,
    status,
    plan: normalisePlan(input.plan),
    trial_ends_at: input.trialEndsAt ?? null,
    notes: (input.notes ?? "").trim(),
  };

  const { data, error } = await serviceDb().from("tenants").insert(row).select().single();
  if (error) {
    // The slug is globally unique on purpose — it is a public identifier — so
    // say which field collided rather than surfacing a constraint name.
    if (error.code === "23505") throw new Error(`The slug "${slug}" is already taken`);
    throw new Error(error.message);
  }

  const tenant = mapTenant(data as Record<string, unknown>);
  await recordTenantAudit(actorEmail, "tenant.create", tenant.id, {
    name: tenant.name, slug: tenant.slug, status: tenant.status, plan: tenant.plan,
  });
  return tenant;
}

export type TenantPatch = Partial<{
  name: string;
  status: TenantStatus;
  plan: string | null;
  trialEndsAt: string | null;
  renewsAt: string | null;
  graceUntil: string | null;
  gstin: string | null;
  notes: string;
}>;

const COLUMN: Record<keyof TenantPatch, string> = {
  name: "name", status: "status", plan: "plan", trialEndsAt: "trial_ends_at",
  renewsAt: "renews_at", graceUntil: "grace_until", gstin: "gstin", notes: "notes",
};

/**
 * Change a tenant, recording what changed.
 *
 * The slug is deliberately NOT patchable. It is a permanent public identifier;
 * changing it breaks whatever already refers to the tenant by it, and "rename
 * the slug" is a migration rather than an edit.
 */
export async function updateTenant(id: string, patch: TenantPatch, actorEmail: string): Promise<Tenant & { notes: string }> {
  const before = await getTenant(id);
  if (!before) throw new Error("No such tenant");

  if (patch.status !== undefined) {
    if (!STATUSES.includes(patch.status)) throw new Error(`Unknown status "${patch.status}"`);
    // The company's own tenant runs the portal the owner is looking at. Its
    // scheduled sending is the company's real WhatsApp traffic, and the cron
    // sweep skips a suspended tenant — so suspending it here would silently
    // stop the company's own broadcasts, drips and follow-ups, from a screen
    // that gives no hint that is what the button does.
    if (id === COMPANY_TENANT_ID && (patch.status === "suspended" || patch.status === "cancelled")) {
      throw new Error("The company's own tenant cannot be suspended — it runs this portal");
    }
    if (id === ownerTenantId() && (patch.status === "suspended" || patch.status === "cancelled")) {
      throw new Error("The business the platform owner works in cannot be suspended");
    }
  }

  // A plan the feature code does not know would silently mean Inbox — refuse it.
  if (patch.plan !== undefined) patch = { ...patch, plan: normalisePlan(patch.plan) };

  const row: Record<string, unknown> = {};
  const changed: Record<string, { from: unknown; to: unknown }> = {};
  for (const [k, column] of Object.entries(COLUMN) as [keyof TenantPatch, string][]) {
    if (patch[k] === undefined) continue;
    const from = (before as unknown as Record<string, unknown>)[k];
    const to = typeof patch[k] === "string" ? (patch[k] as string).trim() : patch[k];
    if (from === to) continue;            // a no-op must not appear in the trail
    row[column] = to;
    changed[k] = { from, to };
  }

  if (Object.keys(row).length === 0) return before;

  const { data, error } = await serviceDb().from("tenants").update(row).eq("id", id).select().single();
  if (error) throw new Error(error.message);

  const after = mapTenant(data as Record<string, unknown>);
  await recordTenantAudit(actorEmail, "tenant.update", id, changed);
  return after;
}

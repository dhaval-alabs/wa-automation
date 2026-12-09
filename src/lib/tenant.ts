// Which business a row belongs to.
//
// This portal was built for one company, and migration 0083 gave every existing
// row to that company so a second one could be added without the first's data
// being ambiguous. Until Mindbird onboards a second tenant, this constant is
// the answer to every "which tenant?" question in the codebase.
//
// It is a literal rather than an environment variable on purpose: it has to be
// the same value here, in 0083's column defaults, and in every later migration.
// An env var would let those three disagree, and the symptom of disagreement is
// data filed under a tenant that does not exist.

export const COMPANY_TENANT_ID = "00000000-0000-0000-0000-000000000001";

/**
 * The business the platform owner works in (OWNER_TENANT_ID).
 *
 * The owner is proven by credentials or a passkey (auth.ts), never by this
 * value — it only decides which workspace the owner's session lands in. Since
 * 9 Dec 2026 that is MindBird.in, the company that runs Mindbird; Analytix Labs
 * is a customer. Unset or not a business id → the company, as before, so a
 * missing or mistyped setting can never strand the owner.
 */
export function ownerTenantId(): string {
  const v = (process.env.OWNER_TENANT_ID ?? "").trim().toLowerCase();
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(v) ? v : COMPANY_TENANT_ID;
}

// Normalise a tenant_id read off a database row.
//
// Falls back to the company rather than throwing, and that is a deliberate
// choice about which way to fail. Every row in the database was attributed by
// migration 0083, so a null here means one of two things: a deployment where
// 0083 has not run yet, or a row written by code that predates tenancy. In both
// cases the row genuinely does belong to the company, because the company is
// the only tenant there is.
//
// The moment a second tenant exists that reasoning expires — a null would then
// be a row of unknown ownership, and guessing "company" could show one
// business another's data.
//
// 0098 is that phase and it is written: it makes tenant_id NOT NULL on every
// tenant-scoped table, so there is no null left to interpret and this fallback
// becomes unreachable rather than merely unwise. Until it has been APPLIED the
// guess is still live, which is why Owner → Health carries a "Row ownership
// (stage 3)" row that turns red the moment a second business goes live with
// unattributed rows still present.
//
// The line below is kept afterwards rather than deleted. A NOT NULL column
// cannot produce a null, so it costs nothing; and if it ever did fire again —
// a new table that missed the migration, a restored backup — returning the
// company is still a better answer than crashing a webhook.
export function asTenantId(value: unknown): string {
  return typeof value === "string" && value.trim() ? value : COMPANY_TENANT_ID;
}

/**
 * May this tenant's scheduled work run — broadcasts, drips, AI follow-ups?
 *
 * 'grace' says yes: a failed payment starts a window in which everything keeps
 * working, which is the whole point of having one. 'suspended' and 'cancelled'
 * say no, and that is what makes suspension mean anything — until something
 * consults this, a suspended tenant's queue drains exactly like a paying one's.
 *
 * Deliberately a function over the status rather than a check at each call
 * site, so that the cron sweep and the billing screens cannot disagree about
 * what "suspended" does.
 *
 * Note this governs SCHEDULED sending only. It does not silence a reply to a
 * customer who just messaged in: dropping inbound conversation mid-thread
 * punishes the tenant's customer for the tenant's unpaid invoice, and a
 * half-answered WhatsApp thread is not a billing lever.
 */
export function tenantMaySend(status: Tenant["status"]): boolean {
  return status === "active" || status === "trialing" || status === "grace";
}

export interface Tenant {
  id: string;
  name: string;
  slug: string;
  // 'grace' = a payment failed and the tenant is inside the window before
  // sending is suspended (0084). Still fully working.
  status: "active" | "trialing" | "grace" | "suspended" | "cancelled";
  createdAt: string;
  plan: string | null;          // null = never sold a plan, NOT the cheapest one
  trialEndsAt: string | null;
  renewsAt: string | null;
  graceUntil: string | null;
  gstin: string | null;
  // 0096. deletedAt non-null = the workspace is dark: no sending, no sign-in,
  // nothing destroyed. purgeAfter null WITH deletedAt set = already purged.
  deletedAt: string | null;
  purgeAfter: string | null;
}

// The tenant register. Throws rather than returning [] on failure: the only
// caller is the owner's own view, and an empty list there would read as "you
// have no customers" — a far worse answer than an error.
export async function listTenants(): Promise<Tenant[]> {
  const { serviceDb } = await import("./supabase");
  // select("*") rather than named columns, deliberately. Naming a column that
  // 0084 has not created yet throws, and this is the only read behind the whole
  // owner board — it would go blank on a deployment that is one migration
  // behind. A wildcard returns whatever exists and the mapping below fills the
  // rest with null, which is also the honest answer for "no plan".
  // serviceDb, not db(): the register is platform-level and a tenant-confined
  // client must not be able to enumerate the other businesses on the platform.
  const { data, error } = await serviceDb()
    .from("tenants").select("*")
    .order("created_at", { ascending: true });
  if (error) throw new Error(`tenant register unavailable: ${error.message}`);
  return (data ?? []).map(r => ({
    id: r.id as string,
    name: r.name as string,
    slug: r.slug as string,
    status: r.status as Tenant["status"],
    createdAt: r.created_at as string,
    plan: (r.plan as string | null) ?? null,
    trialEndsAt: (r.trial_ends_at as string | null) ?? null,
    renewsAt: (r.renews_at as string | null) ?? null,
    graceUntil: (r.grace_until as string | null) ?? null,
    gstin: (r.gstin as string | null) ?? null,
    deletedAt: (r.deleted_at as string | null) ?? null,
    purgeAfter: (r.purge_after as string | null) ?? null,
  }));
}

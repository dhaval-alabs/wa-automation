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
// business another's data. Phase 2 makes tenant_id NOT NULL, which removes the
// possibility rather than the guess, and this fallback becomes unreachable.
export function asTenantId(value: unknown): string {
  return typeof value === "string" && value.trim() ? value : COMPANY_TENANT_ID;
}

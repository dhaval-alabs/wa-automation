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

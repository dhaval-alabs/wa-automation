// Who operates this deployment, for the pages that are legally required to say.
//
// ── Why this is a lib file and not part of the legal page shell ─────────────
//
// It began inside src/app/legal/_shell.tsx, next to the component that uses
// it, which reads well until health.ts needs the same answer. A library
// importing a page component is the wrong direction — and it is also a file
// full of JSX, which the test runner cannot parse at all, so the check that
// matters most here could not be tested where it lived.
//
// ── The failure this exists to catch ────────────────────────────────────────
//
// Every field below has a human-readable fallback, because a policy page that
// throws is worse than one with a gap. The consequence is that the pages
// publish perfectly with the environment completely empty, and the live site
// said "Contact the operator of this service" to every reader, for months,
// with no error anywhere to notice.
//
// So the fallbacks stay, and this list is what stops them being mistaken for
// a finished job.

/**
 * The environment variables that must carry a real value before the legal
 * pages are lawful to publish, with what each one has to contain.
 */
export const LEGAL_IDENTITY_VARS: readonly (readonly [string, string])[] = [
  ["NEXT_PUBLIC_LEGAL_ENTITY", "Registered company name, exactly as incorporated."],
  ["NEXT_PUBLIC_LEGAL_ADDRESS", "Registered office address, including state and PIN code."],
  ["LEGAL_CONTACT_EMAIL", "A monitored address for privacy and legal enquiries."],
  ["LEGAL_GRIEVANCE_OFFICER", "Name of the Grievance Officer — required by DPDP Act s.13."],
] as const;

/**
 * Which identity variables are still unset.
 *
 * Whitespace counts as unset: a value of " " satisfies a truthiness check and
 * renders as nothing at all, which is the same defect wearing a different
 * shape.
 */
export function missingLegalIdentity(): string[] {
  return LEGAL_IDENTITY_VARS
    .map(([v]) => v)
    .filter(v => !(process.env[v] ?? "").trim() && !(v === "LEGAL_CONTACT_EMAIL" && legacyContactEmail()));
}

// ── Why the legal contact has its own variable ───────────────────────────────
//
// PUBLIC_CONTACT_EMAIL / PUBLIC_CONTACT_PHONE are also the COMPANY bot's
// approved contact (guard/sanitize-email.ts, llm.ts approvedContact): the
// AnalytixLabs assistant may give out that inbox, and corrects invented
// addresses on its domain to it. Setting it to the platform's legal inbox
// (e.g. privacy@mindbird.ai) to fill in these pages would have quietly changed
// what the AnalytixLabs bot tells its customers. LEGAL_CONTACT_* keep the two
// apart; PUBLIC_CONTACT_* stays a fallback so an existing setup keeps working.
const legacyContactEmail = () => process.env.PUBLIC_CONTACT_EMAIL?.trim() || "";

/** Whoever operates this deployment, with safe fallbacks for every field. */
export function operatorIdentity() {
  return {
    name: process.env.NEXT_PUBLIC_LEGAL_ENTITY?.trim() || "the operator of this service",
    email: process.env.LEGAL_CONTACT_EMAIL?.trim() || legacyContactEmail(),
    phone: process.env.LEGAL_CONTACT_PHONE?.trim() || process.env.PUBLIC_CONTACT_PHONE?.trim() || "",
    address: process.env.NEXT_PUBLIC_LEGAL_ADDRESS?.trim() || "",
    product: process.env.NEXT_PUBLIC_PRODUCT_NAME?.trim() || "Mindbird",
    // DPDP s.13 requires a NAMED officer whose contact details are published,
    // not a generic support queue. The email falls back to the main contact so
    // the page is never a dead end; missingLegalIdentity() is what reports
    // that the fallback is in use.
    grievance: process.env.LEGAL_GRIEVANCE_OFFICER?.trim() || "",
    grievanceEmail: process.env.LEGAL_GRIEVANCE_EMAIL?.trim() || process.env.LEGAL_CONTACT_EMAIL?.trim() || legacyContactEmail(),
  };
}

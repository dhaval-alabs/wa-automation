// Which business an AI answer is being produced for — or null, meaning "we
// cannot tell, so answer from nothing".
//
// Every read on the AI answer path (knowledge-base search, the answer cache,
// AI personas and functions, the contact profile) filters by this value
// EXPLICITLY. Row-level security alone is not enough here, for two reasons
// established in the 2026-11 AI security audit:
//
//   1. The company (AnalytixLabs) runs on the unconfined service client
//      (tenantcontext.ts runAsCompany). A query without its own tenant filter
//      reads every business's rows — so the company bot was searching every
//      customer's knowledge base and answer cache.
//   2. With enforcement switched off, every request runs unconfined.
//
// The rules, in order:
//   - inside a tenant context (webhook, cron pass, signed-in request): that
//     tenant. This is server-derived — never a value from a request body or
//     from the model.
//   - no context and enforcement OFF: the company. In that mode every insert is
//     attributed to the company by the column default, so the company is the
//     only business whose data exists.
//   - no context and enforcement ON: null. Something reached the AI path
//     without a tenant; guessing "the company" would answer one business's
//     customer from another's knowledge. Callers treat null as "no knowledge"
//     and the reply path hands the chat to a person.

import { currentTenantId } from "./tenantstore";
import { tenantDbAvailable } from "./tenantdb";
import { COMPANY_TENANT_ID } from "./tenant";

// The same test as tenantcontext.ts enforcementEnabled() — duplicated rather
// than imported because importing tenantcontext registers the confined-client
// resolver as a side effect. A test pins the two together.
export function isolationOn(): boolean {
  return tenantDbAvailable() && (process.env.MINDBIRD_TENANT_DB ?? "").trim().toLowerCase() === "on";
}

export function aiTenantId(): string | null {
  const t = currentTenantId();
  if (t) return t;
  return isolationOn() ? null : COMPANY_TENANT_ID;
}

/** True only for the company — the one business the bundled static FAQ belongs to. */
export function isCompanyTenant(tenantId: string | null | undefined): boolean {
  return tenantId === COMPANY_TENANT_ID;
}
